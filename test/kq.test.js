import assert from "node:assert/strict";
import test from "node:test";
import { makeApp, step } from "../src/app.js";
import { handleUpdate } from "../src/bot.js";
import { discoverStep } from "../src/discover.js";
import { regionCsv, summaryCsv } from "../src/export.js";
import { botStep, measureChannel, metrics, verifyRefs } from "../src/measure.js";
import { MTError } from "../src/mt.js";
import { DAY, now } from "../src/util.js";
import { cbq, FakeTelegram, FakeTme, makeEnv, makeFetch, msg } from "./helpers.js";

const VAC = (i, place = "Namangan") => `🏢 Ish joyi: Do'kon ${i}\n• Kerakli xodim: Sotuvchi\n• Maosh: 4 000 000 so'm\n• Talablar: tajriba\n📍 Manzil: ${place} shahri\nMurojaat: +998 90 123 45 ${String(10 + i).slice(-2)}`;

async function setup() {
  const env = makeEnv();
  const tme = new FakeTme();
  const tg = new FakeTelegram();
  const app = await makeApp(env, { fetchImpl: makeFetch(tme, tg) });
  await step(app, 0); // jadvallar va kalit so'zlar
  return { env, tme, tg, app };
}

function fillJobChannel(tme, username, { perDay = 3, days = 10, place = "Namangan", title = "Namangan ish bor" } = {}) {
  const c = tme.add(username, { title, about: "Reklama: @ish_admin\nhttps://t.me/addlist/AbCdEf123", subs: 5000 });
  const t = now();
  let id = 1;
  for (let d = days; d >= 0; d--) for (let k = 0; k < perDay; k++) {
    c.posts.push({ id: id++, text: VAC(id, place) + (id % 5 === 0 ? "\nBoshqa ishlar: @boshqa_kanal" : ""), date: t - d * DAY - k * 3600 - 7200, views: 800 });
  }
  return c;
}

test("ish kanali o'lchanadi: kunlik postlar, viloyat, zanjir orqali yangi kanallar", async () => {
  const { tme, tg, app } = await setup();
  fillJobChannel(tme, "namangan_ish", { perDay: 3, days: 10 });
  tme.channels.namangan_ish.posts[3].text += "\nIsh beruvchi: @akram_aka";
  tg.channels.add("boshqa_kanal");
  await app.db.addCandidates(["namangan_ish"], "qo'lda");
  const row = await app.db.one("SELECT * FROM channels WHERE username='namangan_ish'");
  const r = await measureChannel(app, row);
  assert.equal(r.isJob, 1);
  const c = await app.db.one("SELECT * FROM channels WHERE username='namangan_ish'");
  assert.equal(c.region, "namangan");
  assert.equal(c.subs, 5000);
  assert.ok(c.ppd >= 2.9 && c.ppd <= 3.2, `ppd=${c.ppd}`);
  assert.equal(c.avg_views, 800);
  assert.equal(c.engagement, 16);
  assert.equal(c.admin, "@ish_admin");
  assert.equal(c.original, 1);
  assert.ok(c.next_check > now() + 20 * 3600);
  // 20 tadan ko'p post bo'lgani uchun ikkinchi sahifa ham o'qildi
  assert.ok(tme.requests.some((u) => u.includes("before=")));
  // zanjir: postlardagi nomlar bot orqali tekshiriladi — kanal qo'shiladi, odam (kontakt) yo'q; admin umuman olinmaydi
  assert.equal(await app.db.one("SELECT 1 FROM refs WHERE username='ish_admin'"), null);
  const v = await verifyRefs(app, 10);
  assert.equal(v.channels, 1);
  assert.ok(await app.db.one("SELECT 1 FROM channels WHERE username='boshqa_kanal' AND source='zanjir'"));
  assert.equal(await app.db.one("SELECT 1 FROM channels WHERE username='akram_aka'"), null);
  assert.equal((await app.db.one("SELECT kind FROM refs WHERE username='akram_aka'")).kind, "other");
  assert.ok(await app.db.one("SELECT 1 FROM addlists WHERE slug='AbCdEf123'"));
  assert.ok(await app.db.one("SELECT 1 FROM subs_hist WHERE username='namangan_ish'"));
});

test("ko'chiruvchi kanal: asl manba ulushi past", async () => {
  const { tme, app } = await setup();
  const a = fillJobChannel(tme, "asl_kanal", { perDay: 1, days: 5 });
  const b = tme.add("kochir_kanal", { title: "Ish bor UZ", subs: 900 });
  for (const p of a.posts) b.posts.push({ ...p, date: p.date + 1800 });
  await app.db.addCandidates(["asl_kanal", "kochir_kanal"], "qo'lda");
  for (const u of ["kochir_kanal", "asl_kanal"]) await measureChannel(app, await app.db.one("SELECT * FROM channels WHERE username=?", u));
  // qayta o'lchash: endi ikkala kanalning izlari bazada
  await measureChannel(app, await app.db.one("SELECT * FROM channels WHERE username='kochir_kanal'"));
  const copy = await app.db.one("SELECT original FROM channels WHERE username='kochir_kanal'");
  const orig = await app.db.one("SELECT original FROM channels WHERE username='asl_kanal'");
  assert.equal(copy.original, 0);
  assert.equal(orig.original, 1);
});

test("ish kanali bo'lmagan va yopiq kanallar", async () => {
  const { tme, app } = await setup();
  const c = tme.add("kulgu_kanal", { title: "Kulgili videolar", subs: 20000 });
  for (let i = 1; i <= 10; i++) c.posts.push({ id: i, text: "Bugungi eng kulgili video, do'stlaringizga ulashing va kanalimizga obuna bo'ling! ".repeat(2), date: now() - i * 3600 });
  await app.db.addCandidates(["kulgu_kanal", "yoq_kanal"], "qidiruv");
  for (const u of ["kulgu_kanal", "yoq_kanal"]) await measureChannel(app, await app.db.one("SELECT * FROM channels WHERE username=?", u));
  const k = await app.db.one("SELECT * FROM channels WHERE username='kulgu_kanal'");
  assert.equal(k.is_job, 0);
  assert.ok(k.next_check > now() + 20 * DAY);
  const y = await app.db.one("SELECT * FROM channels WHERE username='yoq_kanal'");
  assert.equal(y.closed, 1);
  assert.equal(y.fails, 1);
});

test("faollik hisoblash: juda faol kanalda 7 kun ko'rilmasa ham kunlik son to'g'ri", () => {
  const t = now();
  const posts = Array.from({ length: 80 }, (_, i) => ({ id: i + 1, date: t - (80 - i) * 1800, views: 50 }));
  const m = metrics(posts, 1000, false, t);
  assert.ok(m.ppd >= 47 && m.ppd <= 49, `ppd=${m.ppd}`);
});

/** Soxta Telegram profil (MT). */
class FakeMT {
  constructor() { this.ready = true; this.calls = []; this.error = null; this.result = []; this.bots = {}; }
  async botInfo(u) { this.calls.push(["botinfo", u]); if (this.error) throw this.error; return this.bots[u] || { about: "", description: "" }; }
  async op(name, arg) { this.calls.push([name, arg]); if (this.error) throw this.error; return this.result; }
  search(q) { return this.op("search", q); }
  recommendations(u) { return this.op("recs", u); }
  chatlist(s) { return this.op("chatlist", s); }
  hashtag(h) { return this.op("hashtag", h); }
}

test("Telegram qidiruvi: kalit so'z, papka, cheklov va uzilgan profil", async () => {
  const { app, tg } = await setup();
  await app.db.set("admin_id", 7);
  const mt = new FakeMT();
  app.mt = mt;
  mt.result = [{ username: "samarqand_ish", title: "Samarqand ish", subs: 100 }, { username: "urgut_vakansiya", title: "Urgut", subs: 50 }];
  let r = await discoverStep(app);
  assert.equal(r.op, "search");
  assert.equal(r.added, 2);
  assert.ok(await app.db.one("SELECT 1 FROM channels WHERE username='samarqand_ish' AND source='qidiruv'"));
  const kw = await app.db.one("SELECT * FROM keywords WHERE q=?", r.arg);
  assert.equal(kw.runs, 1);
  // oraliq vaqt o'tmaguncha yangi so'rov yo'q
  assert.equal((await discoverStep(app)).skipped, "kutish");
  // papka navbatda bo'lsa — birinchi u
  await app.db.addAddlists(["Papka123"]);
  await app.db.set("mt_last", { at: 0 });
  r = await discoverStep(app);
  assert.equal(r.op, "chatlist");
  assert.ok((await app.db.one("SELECT done_at FROM addlists WHERE slug='Papka123'")).done_at > 0);
  // cheklov
  mt.error = new MTError("cheklov", { code: "FLOOD_WAIT", wait: 500 });
  await app.db.set("mt_last", { at: 0 });
  r = await discoverStep(app);
  assert.ok(r.error);
  assert.ok(app.db.get("mt_skip_until") >= now() + 500);
  assert.equal((await discoverStep(app)).skipped, "cheklov");
  // sessiya bekor qilingan
  mt.error = new MTError("bekor", { fatal: true });
  await app.db.set("mt_skip_until", 0);
  await app.db.set("mt_last", { at: 0 });
  await app.db.set("mt_session", "x");
  await discoverStep(app);
  assert.equal(app.db.get("mt_session"), null);
  assert.ok(tg.sent(7).some((m) => m.body.text.includes("profil uzildi")));
});

test("bot: egallash, kanal qo'shish, kanal kartasi va holat", async () => {
  const { app, tg, tme } = await setup();
  await app.db.set("claim_code", "kod123");
  await handleUpdate(app, msg(9, "/start"));
  assert.equal(tg.last().text, "Bu bot shaxsiy.");
  await handleUpdate(app, msg(7, "/start kod123"));
  assert.equal(app.db.get("admin_id"), 7);
  await handleUpdate(app, msg(9, "/start kod123"));
  assert.equal(app.db.get("admin_id"), 7);
  // kanal qo'shish: matn ichida havolalar
  await handleUpdate(app, cbq(7, "add"));
  await handleUpdate(app, msg(7, "https://t.me/andijon_ish @Fargona_Vakansiya t.me/addlist/Xyz12345"));
  assert.ok(await app.db.one("SELECT 1 FROM channels WHERE username='andijon_ish' AND source='qo''lda'"));
  assert.ok(await app.db.one("SELECT 1 FROM channels WHERE username='fargona_vakansiya'"));
  assert.ok(await app.db.one("SELECT 1 FROM addlists WHERE slug='Xyz12345'"));
  // uzatilgan post
  await handleUpdate(app, msg(7, "post", { forward_origin: { type: "channel", chat: { id: -100, username: "Buxoro_Ish", type: "channel" } } }));
  assert.ok(await app.db.one("SELECT 1 FROM channels WHERE username='buxoro_ish'"));
  // kanal kartasi va holat
  fillJobChannel(tme, "andijon_ish", { place: "Andijon", title: "Andijon ish" });
  await measureChannel(app, await app.db.one("SELECT * FROM channels WHERE username='andijon_ish'"));
  await handleUpdate(app, cbq(7, "card"));
  await handleUpdate(app, msg(7, "@andijon_ish"));
  assert.match(tg.last().text, /Andijon ish/);
  await handleUpdate(app, cbq(7, "st:andijon_ish:kelishildi"));
  assert.equal((await app.db.one("SELECT status FROM channels WHERE username='andijon_ish'")).status, "kelishildi");
  await handleUpdate(app, cbq(7, "rg:andijon_ish:fargona"));
  const c = await app.db.one("SELECT region, region_manual FROM channels WHERE username='andijon_ish'");
  assert.deepEqual([c.region, c.region_manual], ["fargona", 1]);
  // qo'lda tanlangan viloyat qayta o'lchashda o'zgarmaydi
  await measureChannel(app, await app.db.one("SELECT * FROM channels WHERE username='andijon_ish'"));
  assert.equal((await app.db.one("SELECT region FROM channels WHERE username='andijon_ish'")).region, "fargona");
  // kalit so'z qo'shish
  await handleUpdate(app, cbq(7, "kwa"));
  await handleUpdate(app, msg(7, "Qo'qon ish bor\nab"));
  assert.ok(await app.db.one("SELECT 1 FROM keywords WHERE q='Qo''qon ish bor' AND custom=1"));
  await handleUpdate(app, cbq(7, "h"));
  assert.match(tg.last().text, /Ish\/vakansiya kanallari: <b>1<\/b>/);
});

test("bot: Telegram profilni ulash (kod va ikki bosqichli parol), maxfiy xabarlar o'chiriladi", async () => {
  const { app, tg } = await setup();
  await app.db.set("admin_id", 7);
  const log = [];
  class Api {}
  const mk = (name) => class { constructor(a) { this.className = name; Object.assign(this, a); } };
  Api.auth = { SignIn: mk("auth.SignIn"), CheckPassword: mk("auth.CheckPassword"), LogOut: mk("auth.LogOut") };
  Api.account = { GetPassword: mk("account.GetPassword") };
  class TelegramClient {
    constructor(session, apiId, apiHash) { this.session = { save: () => "SESSION-" + apiId }; log.push(["new", session.s, apiId, apiHash]); }
    setLogLevel() {}
    async connect() {}
    async destroy() {}
    async sendCode(cred, phone) { log.push(["sendCode", phone]); return { phoneCodeHash: "HASH", isCodeViaApp: true }; }
    async invoke(req) {
      log.push(["invoke", req.className, req.phoneCode]);
      if (req.className === "auth.SignIn") { const e = new Error("SESSION_PASSWORD_NEEDED"); e.errorMessage = "SESSION_PASSWORD_NEEDED"; throw e; }
      if (req.className === "account.GetPassword") return { srp: 1 };
      return {};
    }
    async getMe() { return { id: 55n, username: "zaxira", firstName: "Zaxira" }; }
  }
  app.mt.lib = { TelegramClient, Api, StringSession: class { constructor(s) { this.s = s; } }, computeCheck: async (p, pw) => ({ pw }) };
  await handleUpdate(app, cbq(7, "pfc"));
  await handleUpdate(app, msg(7, "12345"));
  await handleUpdate(app, msg(7, "0123456789abcdef0123456789abcdef"));
  await handleUpdate(app, msg(7, "+998 90 111 22 33"));
  assert.deepEqual(log.find((x) => x[0] === "sendCode"), ["sendCode", "+998901112233"]);
  assert.match(tg.last().text, /chiziqcha/);
  await handleUpdate(app, msg(7, "1-2-3-4-5"));
  assert.ok(log.some((x) => x[1] === "auth.SignIn" && x[2] === "12345"));
  assert.match(tg.last().text, /ikki bosqichli parol/i);
  await handleUpdate(app, msg(7, "maxfiy-parol"));
  assert.equal(app.db.get("mt_session"), "SESSION-12345");
  assert.equal(app.db.get("mt_me").username, "zaxira");
  assert.equal(app.db.get("mt_login"), null);
  assert.match(tg.last().text, /Profil ulandi/);
  // api id, hash, telefon, kod va parol xabarlari o'chirildi
  assert.equal(tg.calls.filter((c) => c.method === "deleteMessage").length, 5);
  assert.ok(!tg.sent().some((m) => /maxfiy-parol|0123456789abcdef/.test(m.body.text)));
});

test("jadval: viloyat varag'i va umumiy xulosa", async () => {
  const { tme, app } = await setup();
  fillJobChannel(tme, "namangan_ish", { perDay: 3 });
  fillJobChannel(tme, "chust_ish", { perDay: 1, place: "Chust", title: "Chust ishlar" });
  await app.db.addCandidates(["namangan_ish", "chust_ish"], "qidiruv");
  for (const u of ["namangan_ish", "chust_ish"]) await measureChannel(app, await app.db.one("SELECT * FROM channels WHERE username=?", u));
  await app.db.run("INSERT INTO subs_hist(username, day, subs) VALUES('namangan_ish', ?, 4800)", Math.floor(now() / DAY) - 7);
  const csv = await regionCsv(app.db, "namangan");
  const lines = csv.trim().split("\r\n");
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^№,Kanal,Havola,Kunlik postlar/);
  assert.match(lines[1], /^1,Namangan ish bor,https:\/\/t\.me\/namangan_ish,"?3(,\d)?"?,/);
  assert.match(lines[1], /,5000,200,/);
  assert.match(lines[1], /,Telegram qidiruvi,/);
  assert.match(lines[2], /chust_ish/);
  const sum = await summaryCsv(app.db);
  assert.match(sum, /Namangan,2,2,/);
  assert.match(sum, /Ish\/vakansiya kanallari,2/);
});

test("Google Sheets: botdan ulash, jadval yaratish, yangilash va uzilish", async () => {
  const env = makeEnv();
  const tme = new FakeTme();
  const tg = new FakeTelegram();
  const base = makeFetch(tme, tg);
  const g = { calls: [], refreshOk: true, missing: false };
  const create0 = () => g.calls.find((c) => c[1] === "spreadsheets")[2];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === "oauth2.googleapis.com") {
      const p = new URLSearchParams(String(init.body));
      g.calls.push(["token", p.get("grant_type")]);
      assert.equal(p.get("client_secret"), "GOCSPX-abcdefghijklmnopqrstuv");
      if (p.get("grant_type") === "authorization_code") {
        assert.equal(p.get("code"), "kod-777");
        assert.equal(p.get("redirect_uri"), "https://kq.example/oauth/google");
        return Response.json({ access_token: "at1", refresh_token: "rt1", expires_in: 3600 });
      }
      if (!g.refreshOk) return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({ access_token: "at2", expires_in: 3600 });
    }
    if (u.hostname === "sheets.googleapis.com") {
      const body = init.body ? JSON.parse(init.body) : {};
      g.calls.push(["sheets", u.pathname.split("/").pop(), body]);
      if (g.missing) { g.missing = false; return Response.json({ error: { message: "not found" } }, { status: 404 }); }
      if (u.pathname === "/v4/spreadsheets/S1" && (init.method || "GET") === "GET") {
        return Response.json({ sheets: (g.titles || create0().sheets.map((x) => x.properties.title)).map((title, i) => ({ properties: { sheetId: i, title } })) });
      }
      if (u.pathname.endsWith("values:batchGet")) return Response.json({ valueRanges: g.sheetValues || [] });
      if (u.pathname === "/v4/spreadsheets") return Response.json({ spreadsheetId: "S1", spreadsheetUrl: "https://docs.google.com/spreadsheets/d/S1/edit" });
      return Response.json({});
    }
    return base(url, init);
  };
  const app = await makeApp(env, { fetchImpl });
  await step(app, 0);
  await app.db.set("admin_id", 7);
  tme.add("toshkent_ish", { title: "Toshkent ish", subs: 1000 });
  await handleUpdate(app, msg(7, "@toshkent_ish"));

  await handleUpdate(app, cbq(7, "sh"));
  assert.match(tg.last().text, /Google hali ulanmagan/);
  assert.match(tg.last().text, /kq\.example\/oauth\/google/);
  await handleUpdate(app, cbq(7, "gcl"));
  await handleUpdate(app, msg(7, "noto'g'ri"));
  assert.match(tg.last().text, /Qaytadan/);
  await handleUpdate(app, msg(7, "123-abc.apps.googleusercontent.com"));
  await handleUpdate(app, msg(7, "GOCSPX-abcdefghijklmnopqrstuv"));
  assert.equal(app.db.get("g_client_id"), "123-abc.apps.googleusercontent.com");
  assert.equal(tg.calls.filter((c) => c.method === "deleteMessage").length, 3);
  assert.match(tg.last().text, /Saqlandi/);

  await handleUpdate(app, cbq(7, "gconn"));
  const btn = tg.last().reply_markup.inline_keyboard[0][0];
  const auth = new URL(btn.url);
  assert.equal(auth.searchParams.get("scope"), "https://www.googleapis.com/auth/drive.file");
  const state = auth.searchParams.get("state");
  assert.equal(state, app.db.get("g_state").state);

  // Google'dan qaytish
  const { oauthCallback, sheetStep } = await import("../src/gsheets.js");
  const waits = [];
  const worker = { fetch: async (req, e) => oauthCallback(await makeApp(e, { fetchImpl }), new URL(req.url), (p) => waits.push(p)) };
  const ctx = {};
  const bad = await worker.fetch(new Request(`https://kq.example/oauth/google?code=x&state=boshqa`), env, ctx);
  assert.match(await bad.text(), /eskirgan/);
  const ok = await worker.fetch(new Request(`https://kq.example/oauth/google?code=kod-777&state=${state}`), env, ctx);
  assert.match(await ok.text(), /Google ulandi/);
  await Promise.all(waits);
  const app2 = await makeApp(env, { fetchImpl });
  assert.equal(app2.db.get("g_refresh"), "rt1");
  assert.equal(app2.db.get("sheet_id"), "S1");
  assert.equal(app2.db.get("g_state"), null);
  assert.ok(tg.sent(7).some((m) => /Jadval: https:\/\/docs\.google\.com/.test(m.body.text)));
  const create = g.calls.find((c) => c[1] === "spreadsheets");
  assert.equal(create[2].sheets.length, 18);
  assert.equal(create[2].sheets[1].properties.title, "Shartnoma");
  const upd = g.calls.filter((c) => c[1] === "values:batchUpdate").pop()[2];
  assert.equal(upd.valueInputOption, "USER_ENTERED");
  assert.ok(upd.data.length === 18 && upd.data.every((d) => d.values.length >= 1));
  // state bir martalik
  const again = await worker.fetch(new Request(`https://kq.example/oauth/google?code=kod-777&state=${state}`), env, ctx);
  assert.match(await again.text(), /eskirgan/);

  // har soatda: vaqti kelmagan — o'tkaziladi; kelganda yangilanadi
  assert.equal((await sheetStep(app2)).skipped, "vaqti emas");
  await app2.db.set("sheet_synced", now() - 3601);
  await app2.db.set("sheet_try", 0);
  // xodim jadvalda «Holat» ni o'zgartirgan — bazaga o'tadi
  g.sheetValues = [{ values: [["№", "Kanal", "Havola", "x", "x", "x", "x", "x", "x", "x", "x", "x", "x", "x", "Holat"], ["1", "Toshkent ish", "https://t.me/toshkent_ish", "", "", "", "", "", "", "", "", "", "", "", "Kelishildi"]] }];
  const r1 = await sheetStep(app2);
  assert.equal(r1.synced, true);
  assert.equal(r1.pulled, 1);
  assert.equal((await app2.db.one("SELECT status FROM channels WHERE username='toshkent_ish'")).status, "kelishildi");
  // botda keyinroq o'zgartirilsa — jadvaldagi eski qiymat ustidan yozmaydi
  await app2.db.run("UPDATE channels SET status='rad', status_at=? WHERE username='toshkent_ish'", now() + 5);
  await app2.db.set("sheet_synced", now() - 3601);
  await app2.db.set("sheet_try", 0);
  assert.equal((await sheetStep(app2)).pulled, 0);
  assert.equal((await app2.db.one("SELECT status FROM channels WHERE username='toshkent_ish'")).status, "rad");
  g.sheetValues = [];

  // eski jadvalda «Shartnoma» varag'i yo'q — qo'shiladi
  g.titles = create0().sheets.map((x) => x.properties.title).filter((t) => t !== "Shartnoma");
  await app2.db.set("sheet_synced", 0);
  await app2.db.set("sheet_try", 0);
  await sheetStep(app2);
  const add = g.calls.filter((c) => c[1] === "S1:batchUpdate").pop()[2].requests.filter((r) => r.addSheet);
  assert.deepEqual(add.map((r) => r.addSheet.properties.title), ["Shartnoma"]);
  // bezak versiyasi eskirgan — barcha varaqlarga «Holat» ro'yxati qo'llanadi
  await app2.db.set("sheet_fmt", 1);
  g.titles = null;
  await app2.db.set("sheet_synced", 0);
  await app2.db.set("sheet_try", 0);
  await sheetStep(app2);
  const fmt = g.calls.filter((c) => c[1] === "S1:batchUpdate").pop()[2].requests;
  assert.equal(fmt.filter((r) => r.setDataValidation).length, 17);
  assert.equal(app2.db.get("sheet_fmt"), 2);
  g.titles = null;

  // jadval o'chirilgan bo'lsa — yangisi yaratiladi
  g.missing = true;
  await app2.db.set("sheet_synced", 0);
  await app2.db.set("sheet_try", 0);
  assert.ok((await sheetStep(app2)).created);

  // ruxsat bekor qilingan
  g.refreshOk = false;
  await app2.db.set("g_access", null);
  await app2.db.set("sheet_synced", 0);
  await app2.db.set("sheet_try", 0);
  await assert.rejects(sheetStep(app2));
  assert.equal(app2.db.get("g_refresh"), null);
  assert.ok(tg.sent(7).some((m) => /Google uzildi/.test(m.body.text)));
  assert.equal((await sheetStep(app2)).skipped, "Google ulanmagan");
});

test("tezz_ishbot uchun manbalar: faqat yaroqli kanallar, rad etilganlar alohida", async () => {
  const { app, tme } = await setup();
  const t = now();
  const ins = (u, o) => app.db.run(`INSERT INTO channels(username, title, region, is_job, closed, ppd, last_post_at, original, sample, haram, status, found_at, source)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?, 'qidiruv')`, u, u, o.region ?? "samarqand", o.is_job ?? 1, o.closed ?? 0, o.ppd ?? 10, o.last ?? t - 3600,
    o.original ?? 0.9, o.sample ?? 20, o.haram ?? 0, o.status ?? "yangi", t);
  await ins("yaxshi_kanal", { ppd: 12 });
  await ins("sust_kanal", { ppd: 1 });
  await ins("eski_kanal", { last: t - 5 * DAY });
  await ins("kochiruvchi", { original: 0.2 });
  await ins("xarom_kop", { haram: 3 });
  await ins("rad_kanal", { status: "rad" });
  await ins("noma_kanal", { region: "noma" });
  await ins("butun_kanal", { region: "butun", ppd: 20 });
  const { sourcesApi } = await import("../src/sources.js");
  const r = await sourcesApi(app, { sources: ["@Yaxshi_Kanal", "boshqa"] });
  assert.deepEqual(r.channels.map((c) => c.username), ["butun_kanal", "yaxshi_kanal"]);
  assert.deepEqual(r.rad, ["rad_kanal"]);
  assert.deepEqual(r.agreed, []);
  await app.db.run("UPDATE channels SET status='kelishildi' WHERE username='sust_kanal'");
  assert.deepEqual((await sourcesApi(app, { sources: ["yaxshi_kanal"] })).agreed.map((c) => c.username), ["sust_kanal"]);
  assert.equal((await app.db.one("SELECT in_source FROM channels WHERE username='yaxshi_kanal'")).in_source, 1);
  const { regionRows } = await import("../src/export.js");
  const rows = await regionRows(app.db, "samarqand");
  assert.ok(rows.some((row) => row[2] === "https://t.me/yaxshi_kanal" && /tezz ish manbasi/.test(row[17])));
});

test("Shartnoma varag'i: manba bo'lgan va gaplashilayotgan kanallar, taklif matni bilan", async () => {
  const { app } = await setup();
  const t = now();
  const ins = (u, o) => app.db.run(`INSERT INTO channels(username, title, region, is_job, closed, ppd, last_post_at, status, in_source, admin, found_at, source)
    VALUES(?,?,?,1,0,?,?,?,?,?,?, 'qidiruv')`, u, o.title || u, o.region || "samarqand", o.ppd || 5, t, o.status || "yangi", o.src ? 1 : 0, o.admin || null, t);
  await ins("manba_a", { src: 1, ppd: 20, title: "Samarqand Ish", admin: "@sam_admin" });
  await ins("manba_b", { src: 1, ppd: 50, status: "kelishildi" });
  await ins("yozildi_c", { status: "yozildi", ppd: 3 });
  await ins("oddiy_d", { ppd: 100 });
  const { dealRows } = await import("../src/export.js");
  const rows = await dealRows(app.db);
  assert.deepEqual(rows.slice(1).map((r) => r[2].split("/").pop()), ["manba_a", "yozildi_c", "manba_b"]);
  assert.match(rows[1][7], /«Samarqand Ish» kanalingizni.*~20 ta vakansiya.*Samarqand/);
  assert.equal(rows[1][5], "@sam_admin");
  // botda taklif matnini o'zgartirish
  await app.db.set("admin_id", 7);
  await handleUpdate(app, cbq(7, "offere"));
  await handleUpdate(app, msg(7, "Salom, {kanal} admini! Kuniga {kunlik} ta e'lon — {viloyat}. Hamkorlik qilamizmi?"));
  assert.equal(app.db.get("offer_text"), "Salom, {kanal} admini! Kuniga {kunlik} ta e'lon — {viloyat}. Hamkorlik qilamizmi?");
  assert.equal((await dealRows(app.db))[1][7], "Salom, Samarqand Ish admini! Kuniga 20 ta e'lon — Samarqand. Hamkorlik qilamizmi?");
});

// ---------------------------------------------------------------- odam qo'shish xizmatlari
const SVC_POSTS = {
  reklama: `Telegram Kanllar , Guruhlar va Botlar uchun Jonli odam qo'shish xizmati:\n\nYopiq ( Заявка - Zayavka ) kanallarga qo'shish narxlari:\n\n1 000 ta odam uchun : 80 000 uzs\n2 000 ta odam uchun: 160 000 uzs\n10 000 ta odam uchun: 800 000 uzs\n\nOchiq kanallarga qo'shish narxlari:\n\n1 000 ta odam uchun : 180 000 uzs\n2 000 ta odam uchun: 360 000 uzs\n10 000 ta odam uchun: 1 800 000 uzs\n\n@SirliShahs`,
  tarqatish: `Umumiy odamlari soni: 150 000+\nPostingiz butun umrga qoladi botda.\n1 ta Reklama tarqatish narxi 150 000 uzs\n2 ta Reklama tarqatish narxi 300 000 uzs\nDoimiy ishlashga kelishiladi\n\n@SirliShahs`,
  tarjima: `@kinoyuklovchirobot ga kanal ulash narxlari\n\nTelegram kanallar uchun.\n\n- 1k obunachi narxi 150ming so'm\n\n(KANAL TURIGA QARAB UZGARADI. )\n\n- Minumum 2k dan boshlanadi\n\nTezlik kuniga 2k dan 5k gacha\n\n-Instagram akkaunt ulash narxi kunlik 400.000\n\nBotga maxsulot yoki kanal reklama narxi - 300.000 ming so'm\n\n18+ va siyosatimizga qarshi  reklama postlari qabul  qilinmaydi oldindan uzur.\n\nTo'lov usuli: Click (Uzcard, Humo)\n\nNarxlar ma'qul kelgan bo'lsa, adminga yozing: @Feruz_mamatov`,
  kino: `Telegram kanallarga Aktiv Uzbek Obunachilar qo'shib beramiz\n\nObunachilar @MovieDimaBot botida majburiy azolik orqali qo'shiladi\n\n1000 та обуначи- 110 000\n5000 та обуначи - 550 000\n10 000 та обуначи - 1.000 000\nKanallarga zayavka ham qoshamiz\n\n18+Kanallar, XBET, MOSTBET, kabi Bukmeker kanallarga Odam qo'shib bermaymiz\n\nMurojaat un Admin: @kino_admin`,
};

test("narx postlari: yopiq/ochiq, majburiy obuna, reklama tarqatish; nakrutka va ish e'loni olinmaydi", async () => {
  const { parseOffer } = await import("../src/offers.js");
  let o = parseOffer(SVC_POSTS.reklama);
  assert.deepEqual(o.subs.map((s) => [s.audience, s.method, s.price]), [["yopiq", "Zayavka", 80000], ["ochiq", "Odam qo'shish", 180000]]);
  assert.equal(o.subs[1].tiers.length, 3);
  assert.deepEqual(o.contacts, ["@SirliShahs"]);
  o = parseOffer(SVC_POSTS.tarqatish);
  assert.equal(o.subs.length, 0);
  assert.deepEqual([o.ads[0].where, o.ads[0].price, o.ads[0].reach], ["Botda tarqatish", 150000, 150000]);
  o = parseOffer(SVC_POSTS.tarjima);
  assert.deepEqual([o.subs[0].method, o.subs[0].price, o.min_qty], ["Majburiy obuna (bot orqali)", 150000, 2000]);
  assert.equal(o.ads[0].price, 300000); // Instagram narxi (400 000) olinmadi
  assert.ok(o.conditions.includes("narx kanal turiga qarab o'zgaradi"));
  assert.deepEqual(o.warnings, []);
  assert.match(o.speed, /kuniga 2k dan 5k/);
  o = parseOffer(SVC_POSTS.kino);
  assert.deepEqual([o.subs[0].method, o.subs[0].price], ["Majburiy obuna (bot orqali)", 110000]);
  assert.ok(o.conditions.some((c) => /bukmeker/.test(c)));
  assert.deepEqual(o.contacts, ["@kino_admin"]); // narxlardagi raqamlar telefon deb olinmadi
  assert.equal(parseOffer("Arzon nakrutka! 1000 obunachi 15 000 so'm, ko'rishlar nakrutka"), null);
  assert.equal(parseOffer(VAC(1)), null);
  assert.deepEqual(parseOffer("Jonli odam qo'shamiz! 1000 ta obunachi 25 000 so'm. Oldindan to'lov.").warnings, ["oldindan to'lov", "juda arzon — bot bo'lishi mumkin"]);
});

test("xizmat kanali o'lchanadi: narxlar bazaga, narx o'zgarishi, jadval qatorlari va bot bo'limi", async () => {
  const { app, tme, tg } = await setup();
  await app.db.set("admin_id", 7);
  const t = now();
  const a = tme.add("sirli_reklama", { title: "Reklama Xizmatlari", subs: 3000 });
  a.posts.push({ id: 5, text: SVC_POSTS.tarqatish, date: t - 3 * DAY, views: 900 }, { id: 6, text: SVC_POSTS.reklama, date: t - 2 * DAY, views: 900 });
  const b = tme.add("kinomorr_ads", { title: "Kinomorr ads", about: "Narxlar: https://t.me/kinomorr_ads/2", subs: 800 });
  b.posts.push({ id: 2, text: SVC_POSTS.kino, date: t - 200 * DAY, views: 100 });
  for (let i = 3; i <= 30; i++) b.posts.push({ id: i, text: `Yangi kino qism ${i}. Tomosha qiling va do'stlaringizga ulashing!`, date: t - (40 - i) * DAY, views: 100 });
  await app.db.addCandidates(["sirli_reklama", "kinomorr_ads"], "qidiruv");
  for (const u of ["sirli_reklama", "kinomorr_ads"]) {
    const r = await measureChannel(app, await app.db.one("SELECT * FROM channels WHERE username=?", u));
    assert.equal(r.isSvc, 1, u);
  }
  const ch = await app.db.one("SELECT * FROM channels WHERE username='sirli_reklama'");
  assert.equal(ch.is_svc, 1);
  assert.ok(ch.next_check < t + 2 * DAY); // xizmat kanallari kuzatib boriladi
  // eski post (kanal tavsifidagi havola orqali) o'qildi
  assert.ok(await app.db.one("SELECT 1 FROM offers WHERE username='kinomorr_ads' AND kind='subs' AND price=110000"));

  const { subsRows } = await import("../src/svcsheet.js");
  let rows = await subsRows(app.db);
  assert.deepEqual(rows.slice(1).map((r) => [r[2].split("/").pop(), r[6]]), [["sirli_reklama", 80000], ["kinomorr_ads", 110000], ["sirli_reklama", 180000]]);
  assert.match(rows[2][11], /eski narx/);
  assert.equal(rows[1][12], "https://t.me/sirli_reklama/6");
  // reklama tarqatish narxi saqlanmaydi
  assert.equal(await app.db.one("SELECT 1 FROM offers WHERE kind<>'subs'"), null);

  // narx o'zgardi → prev_price va kunlik xabar
  a.posts[1].text = SVC_POSTS.reklama.replace("80 000 uzs", "70 000 uzs").replace("160 000", "140 000");
  await measureChannel(app, await app.db.one("SELECT * FROM channels WHERE username='sirli_reklama'"));
  const off = await app.db.one("SELECT price, prev_price FROM offers WHERE username='sirli_reklama' AND audience='yopiq'");
  assert.deepEqual([off.price, off.prev_price], [70000, 80000]);
  const { svcDigest } = await import("../src/offers.js");
  await app.db.set("svc_digest_day", null);
  const realNow = Date.now;
  Date.now = () => Date.UTC(2026, 0, 10, 6, 0); // Toshkent 11:00
  try { assert.ok((await svcDigest(app)) > 0); } finally { Date.now = realNow; }
  assert.match(tg.last().text, /80 000 so'm → 70 000 so'm/);
  assert.deepEqual(app.db.get("svc_events"), []);

  // firibgar — ro'yxat oxirida
  await app.db.run("UPDATE channels SET svc_status='firibgar' WHERE username='sirli_reklama'");
  rows = await subsRows(app.db);
  assert.equal(rows[1][2], "https://t.me/kinomorr_ads");
  assert.equal(rows[3][15], "Firibgar");

  await handleUpdate(app, cbq(7, "sv"));
  const text = tg.last().text;
  assert.match(text, /Odam qo'shish xizmatlari/);
  assert.match(text, /110 000 so'm — @kinomorr_ads/);
  assert.doesNotMatch(text, /@sirli_reklama/); // firibgar ko'rsatilmaydi
  assert.match(text, /kichik buyurtma/);
  await handleUpdate(app, cbq(7, "cd:kinomorr_ads"));
  assert.match(tg.last().text, /1000 ta odam: <b>110 000 so'm<\/b>/);
  await handleUpdate(app, cbq(7, "ss:kinomorr_ads:yaxshi"));
  assert.equal((await app.db.one("SELECT svc_status FROM channels WHERE username='kinomorr_ads'")).svc_status, "yaxshi");
});

test("uzatilgan narx posti: kanal xizmatlar ro'yxatiga tushadi", async () => {
  const { app, tg } = await setup();
  await app.db.set("admin_id", 7);
  await handleUpdate(app, msg(7, SVC_POSTS.tarjima, { forward_origin: { type: "channel", message_id: 44, date: now() - 3600, chat: { id: -100, username: "Tarjimalar_reklama", title: "Tarjimalar reklama", type: "channel" } } }));
  assert.match(tg.last().text, /Narx posti o'qildi/);
  const c = await app.db.one("SELECT is_svc, title FROM channels WHERE username='tarjimalar_reklama'");
  assert.deepEqual([c.is_svc, c.title], [1, "Tarjimalar reklama"]);
  assert.ok(await app.db.one("SELECT 1 FROM offers WHERE id='tarjimalar_reklama:44:subs:' AND price=150000"));
});

test("xizmatlar qidiruvi: kalit so'zlar, heshteglar va o'xshash xizmat kanallari", async () => {
  const { app } = await setup();
  assert.ok(await app.db.one("SELECT 1 FROM keywords WHERE kind='xizmat' AND q='jonli obunachi'"));
  const { nextOp } = await import("../src/discover.js");
  await app.db.run("UPDATE keywords SET last_run=?", now());
  assert.deepEqual(await nextOp(app.db, 23), { op: "hashtag", arg: "odamqoshish" });
  assert.deepEqual(await nextOp(app.db, 7), { op: "hashtag", arg: "vakansiya" });
  await app.db.addCandidates(["svc_kanal"], "qidiruv");
  await app.db.run("UPDATE channels SET is_svc=1, subs=100 WHERE username='svc_kanal'");
  assert.deepEqual(await nextOp(app.db, 6), { op: "recs", arg: "svc_kanal" });
});

test("kino bot posti: 100 ta jonli / 100 ta zayafka; tayyor zayavka kanal sotuvi va reklama olinmaydi", async () => {
  const { parseOffer } = await import("../src/offers.js");
  const o = parseOffer("@Nikleyr_Kino_Bot   130k\n\nKino botimiz orqali jonli odam\nSoni va zayafka qo'shib beramiz\n\nMinimum 500ta obunachi 😞\nMaksimum 10 000 ta obunachi 😀\n\n100 ta jonli uchun 12ming so'm 🤩\n100 ta zayafka orqali 8 ming so'm\n\nKunlik tezligi 1000 ta obunachi 😀\n\nDiqqat bu nakrutka emas ❌\nHammasi jonli obunachi ✅\n\nMurojaat uchun admin\n@sultonmurod_qosimov");
  assert.deepEqual(o.subs.map((s) => [s.method, s.price]), [["Majburiy obuna (bot orqali)", 120000], ["Zayavka (bot orqali)", 80000]]);
  assert.equal(o.min_qty, 500);
  assert.match(o.speed, /1000 ta/);
  assert.deepEqual(o.contacts, ["@sultonmurod_qosimov"]);
  assert.equal(parseOffer("Tayor zayafka kanallar ham  bor 🤩\n\n2k 120 ming so'm 😉\n\n3k 180.ming so'm😳\n\n10k 500 ming som💸\n\nMurojat uchun @Sultonmurod_qosimov"), null);
  assert.equal(parseOffer("Tayyor zayavkali kanallar sotiladi:\n2000 ta zayavka — 120 000 so'm\n5000 ta zayavka — 300 000 so'm\n@x_admin"), null);
  const { app } = await setup();
  assert.equal(await saveOffersFor(app, "@garantsavdo01 kanal sotish uchun reklama  35ming so'm 💸Post butun umurga qoladi\n\n130k obunachi  @Nikleyr_Kino_Bot\nBotimizga habar yuborish ham mumkin\nNarxi 150ming som💸"), 0);
});

async function saveOffersFor(app, text) {
  const { saveOffers } = await import("../src/offers.js");
  return saveOffers(app.db, "t_kanal", [{ id: 1, text, date: now() }]);
}

test("ish e'loni joylash narxi xizmat hisoblanmaydi", async () => {
  const { parseOffer } = await import("../src/offers.js");
  assert.equal(parseOffer("Vakansiya joylash narxi: 1 ta e'lon 35 000 so'm. Reklama uchun: @kasb_admin"), null);
  assert.equal(parseOffer("Kanalimizda reklama narxi 100 000 so'm. Admin: @a_admin @A_admin").contacts.length, 1);
});

test("post tahrirlanib narx yo'qolsa — eski narx qatori ham olib tashlanadi", async () => {
  const { app, tme } = await setup();
  const c = tme.add("eski_xizmat", { title: "Xizmat", subs: 500 });
  c.posts.push({ id: 1, text: SVC_POSTS.kino, date: now() - DAY, views: 50 });
  await app.db.addCandidates(["eski_xizmat"], "qidiruv");
  const m = async () => measureChannel(app, await app.db.one("SELECT * FROM channels WHERE username='eski_xizmat'"));
  assert.equal((await m()).isSvc, 1);
  c.posts[0].text = "Kanalimiz yopildi, rahmat hammaga! Yangi loyihalarimizni kuting, tez orada qaytamiz.";
  assert.equal((await m()).isSvc, 0);
  assert.equal(await app.db.one("SELECT 1 FROM offers WHERE username='eski_xizmat'"), null);
  assert.ok(await app.db.one("SELECT 1 FROM channels WHERE username='eski_xizmat'")); // kanal o'zi o'chmaydi
});

test("vakansiya agentligining reklama narxi xizmatlar ro'yxatiga tushmaydi", async () => {
  const { app, tme } = await setup();
  const c = tme.add("agent_ads", { title: "Vakansiyalar agentligi", subs: 900 });
  c.posts.push({ id: 1, text: "Kanalimizga reklama narxi 100 000 so'm. Obunachilar 900+. Admin: @agent_admin", date: now() - DAY, views: 50 });
  await app.db.addCandidates(["agent_ads"], "qidiruv");
  const r = await measureChannel(app, await app.db.one("SELECT * FROM channels WHERE username='agent_ads'"));
  assert.equal(r.isSvc, 0);
});

test("xizmatlar jadvali: eski «Reklama tarqatish» varag'i olinadi, «Holat» jadvaldan o'qiladi", async () => {
  const env = makeEnv();
  const tme = new FakeTme();
  const tg = new FakeTelegram();
  const base = makeFetch(tme, tg);
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === "oauth2.googleapis.com") return Response.json({ access_token: "at", expires_in: 3600 });
    if (u.hostname === "sheets.googleapis.com") {
      const body = init.body ? JSON.parse(init.body) : {};
      calls.push([init.method || "GET", u.pathname.split("/").pop(), body]);
      if ((init.method || "GET") === "GET" && u.pathname === "/v4/spreadsheets/X1") {
        return Response.json({ sheets: [{ properties: { sheetId: 0, title: "Obunachi qo'shish" } }, { properties: { sheetId: 1, title: "Reklama tarqatish" } }] });
      }
      if (u.pathname.endsWith("values:batchGet")) {
        return Response.json({ valueRanges: [{ values: [["№", "Xizmat", "Havola", "Holat"], [1, "K", "https://t.me/kino_xizmat", "Sinaldi — yaxshi"]] }] });
      }
      return Response.json({});
    }
    return base(url, init);
  };
  const app = await makeApp(env, { fetchImpl });
  await step(app, 0);
  await app.db.set("g_refresh", "rt");
  await app.db.set("svc_sheet_id", "X1");
  await saveOffersFor(app, SVC_POSTS.kino);
  await app.db.addCandidates(["t_kanal"], "qidiruv");
  await app.db.run("UPDATE offers SET username='kino_xizmat'");
  await app.db.addCandidates(["kino_xizmat"], "qidiruv");
  await app.db.run("UPDATE channels SET is_svc=1 WHERE username='kino_xizmat'");
  const { syncSvcSheet } = await import("../src/svcsheet.js");
  const r = await syncSvcSheet(app);
  assert.equal(r.pulled, 1);
  assert.equal((await app.db.one("SELECT svc_status FROM channels WHERE username='kino_xizmat'")).svc_status, "yaxshi");
  const reqs = calls.find((c) => c[1] === "X1:batchUpdate")[2].requests;
  assert.deepEqual(reqs[0], { deleteSheet: { sheetId: 1 } });
  // yangi varaqlar qo'shiladi (bor varaqlar qayta yaratilmaydi)
  assert.deepEqual(reqs.filter((x) => x.addSheet).map((x) => x.addSheet.properties.title), ["Sinov buyurtmalar", "O'sish", "Qo'llanma"]);
  const written = calls.find((c) => c[1] === "values:batchUpdate")[2].data;
  assert.deepEqual(written.map((d) => d.range), ["'Obunachi qo''shish'!A1", "'Sinov buyurtmalar'!A1", "'O''sish'!A1", "'Qo''llanma'!A1"]);
  assert.equal(written[0].values[1][2], "https://t.me/kino_xizmat");
  assert.equal(written[0].values[1][15], "Sinaldi — yaxshi");
  assert.match(written[0].values[1][18], /@kino_xizmat kanalingizdagi odam qo'shish xizmati[\s\S]*kafolat/);
  calls.length = 0;
  await syncSvcSheet(app);
  assert.equal(calls.filter((c) => c[1] === "X1:batchUpdate").length, 0); // varaq bir marta olinadi
});

test("kino botlar: qidiruvda topiladi, tavsifidagi kanal tekshiriladi va xizmat narxi olinadi", async () => {
  const { app, tme, tg } = await setup();
  await app.db.set("admin_id", 7);
  // qidiruv botlarni ham qaytaradi
  const mt = new FakeMT();
  app.mt = mt;
  mt.result = Object.assign([{ username: "world_kino", title: "World kino", subs: 100 }], { bots: ["worldkino_bot", "nikleyr_kino_bot"] });
  await app.db.run("UPDATE keywords SET last_run=? WHERE kind<>'kino'", now());
  await app.db.set("mt_ops", 1); // keyingi amal — 2: kino so'zlari navbati
  const r = await discoverStep(app);
  assert.equal(r.op, "search");
  assert.ok((await app.db.one("SELECT kind FROM keywords WHERE q=?", r.arg)).kind === "kino");
  assert.equal((await app.db.one("SELECT COUNT(*) AS n FROM bots")).n, 2);
  // bot tavsifi: egasining kanali va reklama admini
  tme.bots.nikleyr_kino_bot = { title: "Qasoskorlar: qiyomat kuni", html: 'Eng zor filmlar❤️<br/>Reklama uchun <a href="https://t.me/admim_s">@admim_s</a><br/>Kanal: <a href="https://t.me/sulton_xizmat">t.me/sulton_xizmat</a>' };
  tme.bots.worldkino_bot = { title: "World kino", html: "Kino kodini yuboring" };
  await botStep(app, 5);
  const b = await app.db.one("SELECT * FROM bots WHERE username='nikleyr_kino_bot'");
  assert.equal(b.refs, 2);
  assert.match(b.about, /Reklama uchun @admim_s/);
  // getChat: sulton_xizmat — kanal, admim_s — odam
  tg.channels.add("sulton_xizmat");
  await verifyRefs(app, 10);
  const ch = await app.db.one("SELECT source FROM channels WHERE username='sulton_xizmat'");
  assert.equal(ch.source, "kinobot");
  assert.equal(await app.db.one("SELECT 1 FROM channels WHERE username='admim_s'"), null);
  // kanalda odam qo'shish narxi bor → xizmatlar ro'yxatida
  const c = tme.add("sulton_xizmat", { title: "Admin", subs: 570 });
  c.posts.push({ id: 9, text: "Kino botimiz orqali jonli odam\nSoni va zayafka qo'shib beramiz\n\nMinimum 500ta obunachi\n\n100 ta jonli uchun 12ming so'm\n100 ta zayafka orqali 8 ming so'm\n\nMurojaat uchun admin @sultonmurod_qosimov", date: now() - DAY, views: 600 });
  const m = await measureChannel(app, await app.db.one("SELECT * FROM channels WHERE username='sulton_xizmat'"));
  assert.equal(m.isSvc, 1);
  await handleUpdate(app, cbq(7, "sv"));
  assert.match(tg.last().text, /80 000 so'm — @sulton_xizmat/);
  assert.match(tg.last().text, /Kino botlar: 2 ta topildi, 2 tasining tavsifi o'qildi/);
});

test("kino kanal o'z botini ko'rsatadi; botni qo'lda yuborish ham mumkin", async () => {
  const { app, tme, tg } = await setup();
  await app.db.set("admin_id", 7);
  const k = tme.add("uzbek_kino_hd", { title: "Uzbek kino HD", about: "Kino kodlari: @UzMoviBot", subs: 5000 });
  for (let i = 1; i <= 5; i++) k.posts.push({ id: i, text: `Kino kodi: ${100 + i}. Botimiz: @kodli_kino_bot`, date: now() - i * 3600 });
  await app.db.addCandidates(["uzbek_kino_hd"], "qidiruv");
  await measureChannel(app, await app.db.one("SELECT * FROM channels WHERE username='uzbek_kino_hd'"));
  const names = (await app.db.all("SELECT username FROM bots ORDER BY username")).map((r) => r.username);
  assert.deepEqual(names, ["kodli_kino_bot", "uzmovibot"]);
  await handleUpdate(app, msg(7, "@World_Kino_Bot"));
  assert.match(tg.last().text, /1 ta bot qabul qilindi/);
  assert.ok(await app.db.one("SELECT 1 FROM bots WHERE username='world_kino_bot'"));
  assert.equal(await app.db.one("SELECT 1 FROM channels WHERE username='world_kino_bot'"), null);
});

test("tezlik: kino/xizmat so'zlari har 2-amalda navbatma-navbat, kino kanallar tavsiyasi, botning to'liq tavsifi", async () => {
  const { app, tg } = await setup();
  const { nextOp } = await import("../src/discover.js");
  const kinds = [];
  for (let c = 0; c < 6; c += 2) {
    const op = await nextOp(app.db, c);
    kinds.push((await app.db.one("SELECT kind FROM keywords WHERE q=?", op.arg)).kind);
    await app.db.run("UPDATE keywords SET last_run=? WHERE q=?", now(), op.arg);
  }
  assert.deepEqual(kinds, ["kino", "xizmat", "kino"]);
  assert.equal(app.db.get("mt_interval_sec"), 60);
  // kino kanal o'lchanadi → belgilanadi → o'xshash kanallar so'raladi
  await app.db.addCandidates(["uzbek_kino_hd"], "qidiruv");
  await app.db.run("UPDATE channels SET is_kino=1, subs=900 WHERE username='uzbek_kino_hd'");
  assert.deepEqual(await nextOp(app.db, 3), { op: "recs", arg: "uzbek_kino_hd" });
  // t.me da tavsifi bo'sh bot — profil orqali to'liq tavsif
  await app.db.addBots(["bosh_kino_bot"], "qidiruv");
  await app.db.run("UPDATE bots SET checked_at=?, refs=0", now());
  assert.deepEqual(await nextOp(app.db, 5), { op: "botinfo", arg: "bosh_kino_bot" });
  const mt = new FakeMT();
  app.mt = mt;
  mt.bots.bosh_kino_bot = { about: "", description: "Kinolar kodi bilan.\nKanalimiz: t.me/bosh_kino_kanal\nReklama: @bosh_admin" };
  await app.db.set("admin_id", 7);
  await app.db.set("mt_ops", 4);
  const r = await discoverStep(app);
  assert.deepEqual([r.op, r.refs], ["botinfo", 2]);
  assert.ok((await app.db.one("SELECT full_at FROM bots WHERE username='bosh_kino_bot'")).full_at > 0);
  // kino bot havolalari zanjir navbatidan oldin tekshiriladi
  await app.db.addRefs(Array.from({ length: 30 }, (_, i) => "zanjir_kanal" + i));
  await app.db.run("UPDATE refs SET at=0 WHERE src IS NULL");
  tg.channels.add("bosh_kino_kanal");
  await verifyRefs(app, 2);
  assert.equal((await app.db.one("SELECT source FROM channels WHERE username='bosh_kino_kanal'")).source, "kinobot");
});

test("holat oynasida kino botlar va xizmatlar soni", async () => {
  const { app, tg } = await setup();
  await app.db.set("admin_id", 7);
  await app.db.addBots(["a_kino_bot", "b_kino_bot"], "qidiruv");
  await handleUpdate(app, cbq(7, "h"));
  assert.match(tg.last().text, /kino botlar: 2 \(tavsifi o'qilgan: 0\)/);
  assert.match(tg.last().text, /Kino so'zlari: 0 \/ 73/);
});

test("tekshirish navbati: Bot API cheklasa (429) t.me orqali davom etadi", async () => {
  const { app, tme, tg } = await setup();
  const orig = tg.handle.bind(tg);
  tg.handle = (method, body) => (method === "getChat" ? { __error: [429, "Too Many Requests: retry after 40000", 40000] } : orig(method, body));
  tme.add("ochiq_kanal", { title: "Ochiq", subs: 10 });
  await app.db.addRefs(["ochiq_kanal", "oddiy_odam"], "kinobot");
  const r = await verifyRefs(app, 10);
  assert.equal(r.checked, 2);
  assert.equal(r.via.tme, 2);
  assert.ok(app.db.get("refs_api_skip_until") > now() + 30000);
  assert.equal((await app.db.one("SELECT source FROM channels WHERE username='ochiq_kanal'")).source, "kinobot");
  assert.equal((await app.db.one("SELECT kind FROM refs WHERE username='oddiy_odam'")).kind, "other");
});

test("o'z kanallarimiz: tezz_ishbot yuboradi, O'sish varag'i; sinov buyurtma botdan yoziladi va 7 kundan keyin baholanadi", async () => {
  const { app, tme, tg } = await setup();
  await app.db.set("admin_id", 7);
  const { sourcesApi } = await import("../src/sources.js");
  const { growthRows, ordersStep, orderRows } = await import("../src/orders.js");
  await sourcesApi(app, { sources: [], own: [{ username: "Bizda_Ish_Sam", title: "Bizda ish Samarqand", subs: 70 }, { username: null, title: "yopiq" }] });
  assert.deepEqual((await app.db.all("SELECT username, subs FROM own")).map((r) => ({ ...r })), [{ username: "bizda_ish_sam", subs: 70 }]);
  const g = await growthRows(app.db);
  assert.equal(g[0][1], "Bizda ish Samarqand");
  assert.equal(g[2][1], 70);

  // xizmat kanali
  await app.db.addCandidates(["kino_rek"], "qidiruv");
  await app.db.run("UPDATE channels SET is_svc=1, title='Kino rek' WHERE username='kino_rek'");
  await app.db.run("INSERT INTO offers(id, username, kind, method, price, contacts, post_date) VALUES('x','kino_rek','subs','Zayavka (bot orqali)',100000,'@rek_admin',?)", now());
  tme.add("bizda_ish_sam", { title: "Bizda ish Samarqand", subs: 72 });

  await handleUpdate(app, cbq(7, "cd:kino_rek"));
  assert.ok(JSON.stringify(tg.last().reply_markup).includes("ob:kino_rek"));
  await handleUpdate(app, cbq(7, "ob:kino_rek"));
  assert.match(tg.last().text, /Sinov buyurtma/);
  await handleUpdate(app, cbq(7, "ob2:kino_rek:0"));
  await handleUpdate(app, msg(7, "1 000"));
  await handleUpdate(app, msg(7, "120 ming"));
  assert.match(tg.last().text, /#1 yozildi[\s\S]*Hozirgi obunachilar: <b>72<\/b>/);
  const o = await app.db.one("SELECT * FROM orders");
  assert.equal(o.qty, 1000); assert.equal(o.paid, 120000); assert.equal(o.base, 72); assert.equal(o.target, "bizda_ish_sam");

  // adminga xabar: tayyor savollar va admin havolasi
  await handleUpdate(app, cbq(7, "am:kino_rek"));
  assert.match(tg.last().text, /@kino_rek kanalingizdagi[\s\S]*1000 tasi 100 000 so'm/);
  assert.ok(JSON.stringify(tg.last().reply_markup).includes("https://t.me/rek_admin"));

  const realNow = Date.now;
  try {
    // 1-kun: 950 ta keldi
    tme.channels.bizda_ish_sam.subs = 1022;
    Date.now = () => realNow() + 1 * DAY * 1000;
    assert.equal((await ordersStep(app)).checked, 1);
    // 7-kun: bir qismi chiqib ketdi
    tme.channels.bizda_ish_sam.subs = 842;
    Date.now = () => realNow() + 8 * DAY * 1000;
    assert.equal((await ordersStep(app)).done, 1);
  } finally { Date.now = realNow; }
  const done = await app.db.one("SELECT * FROM orders");
  assert.equal(done.peak, 1022); assert.equal(done.cur, 842);
  // keldi 950 (95%), qoldi 770 (81%) → yaxshi; 1000 ta qolgan odam = 120000/770*1000
  assert.equal((await app.db.one("SELECT svc_status FROM channels WHERE username='kino_rek'")).svc_status, "yaxshi");
  const note = tg.sent(7).pop().body.text;
  assert.match(note, /keldi 950 \(95%\), qoldi 770 \(81%\), 1000 ta qolgan odam — 155 844 so'm/);
  const rows = await orderRows(app.db);
  assert.equal(rows[1][13], 155844);
  assert.equal(rows[1][14], "yaxshi");
});

test("sinov buyurtma: odam kelmasa — yomon va «Firibgar» tugmasi; qo'lda firibgar o'zgarmaydi", async () => {
  const { app, tme, tg } = await setup();
  await app.db.set("admin_id", 7);
  const { createOrder, ordersStep } = await import("../src/orders.js");
  await app.db.addCandidates(["soxta_rek"], "qidiruv");
  await app.db.run("UPDATE channels SET is_svc=1 WHERE username='soxta_rek'");
  tme.add("mening_kanal", { title: "M", subs: 500 });
  await createOrder(app, { svc: "soxta_rek", target: "@mening_kanal", qty: 1000, paid: 100000 });
  const realNow = Date.now;
  try {
    tme.channels.mening_kanal.subs = 560;
    Date.now = () => realNow() + 8 * DAY * 1000;
    await ordersStep(app);
  } finally { Date.now = realNow; }
  assert.equal((await app.db.one("SELECT svc_status FROM channels WHERE username='soxta_rek'")).svc_status, "yomon");
  const last = tg.sent(7).pop().body;
  assert.match(last.text, /deyarli odam kelmadi/);
  assert.ok(JSON.stringify(last.reply_markup).includes("ss:soxta_rek:firibgar"));
});

test("bir admin — bir nechta xizmat: jadvalda va kartada ko'rsatiladi, firibgar bo'lsa ogohlantiradi", async () => {
  const { app, tg } = await setup();
  await app.db.set("admin_id", 7);
  const { adminGroups } = await import("../src/orders.js");
  const { subsRows } = await import("../src/svcsheet.js");
  for (const [u, c, st] of [["rek_bir", "@Admin_A, +998 90 111 22 33", "yangi"], ["rek_ikki", "@admin_a", "firibgar"], ["rek_uch", "+998901112233", "yangi"], ["rek_tort", "@boshqa_admin, @kino_bot", "yangi"], ["rek_besh", "@kino_bot", "yangi"]]) {
    await app.db.addCandidates([u], "qidiruv");
    await app.db.run("UPDATE channels SET is_svc=1, svc_status=? WHERE username=?", st, u);
    await app.db.run("INSERT INTO offers(id, username, kind, price, contacts, post_date) VALUES(?,?,'subs',100000,?,?)", u, u, c, now());
  }
  const g = await adminGroups(app.db);
  assert.deepEqual(g.get("rek_bir").siblings, ["rek_ikki", "rek_uch"]);
  assert.deepEqual(g.get("rek_uch").firib, []);
  assert.deepEqual(g.get("rek_bir").firib, ["rek_ikki"]);
  assert.equal(g.get("rek_tort"), undefined); // umumiy kino bot — admin emas
  const rows = await subsRows(app.db);
  const r1 = rows.find((r) => r[2] === "https://t.me/rek_bir");
  assert.equal(r1[17], "@rek_ikki, @rek_uch");
  assert.match(r1[11], /@rek_ikki xizmati «Firibgar»/);
  await handleUpdate(app, cbq(7, "cd:rek_bir"));
  assert.match(tg.last().text, /Shu adminning boshqa xizmatlari: @rek_ikki, @rek_uch[\s\S]*«Firibgar» deb belgilangan/);
});

test("kuzatuvchi: navbat to'xtasa xabar beradi (takrorlamaydi), tuzalganda «tiklandi» deydi", async () => {
  const { app, tg } = await setup();
  await app.db.set("admin_id", 7);
  await app.db.set("mt_session", "s");
  const { watchStep, markProgress } = await import("../src/watch.js");
  const realNow = Date.now;
  const base = realNow();
  try {
    assert.ok(app.db.get("ok_at")); // birinchi qadamda boshlang'ich vaqtlar yozildi
    await app.db.batch(Array.from({ length: 60 }, (_, i) => ["INSERT INTO refs(username, at) VALUES(?, ?)", "ref_nom_" + i, now()]));
    await app.db.set("refs_api_skip_until", now() + 99999);
    Date.now = () => base + 3 * 3600 * 1000;
    await app.db.set("mt_last", { op: "search", at: now(), found: 1, added: 0 });
    let w = await watchStep(app);
    assert.deepEqual(w.problems, ["refs"]);
    const n = tg.sent(7).length;
    assert.match(tg.sent(7).pop().body.text, /tekshirish navbati yurmayapti[\s\S]*60 ta[\s\S]*Telegram bot so'rovlari/);
    Date.now = () => base + 3.5 * 3600 * 1000;
    w = await watchStep(app);
    assert.equal(tg.sent(7).length, n); // 6 soat ichida takrorlanmaydi
    await markProgress(app, { refs: { checked: 5 }, errors: [] });
    Date.now = () => base + 4 * 3600 * 1000;
    w = await watchStep(app);
    assert.deepEqual(w.problems, []);
    assert.match(tg.sent(7).pop().body.text, /✅ Kanal nomlarini tekshirish navbati yana yurayapti/);
    // ichki xato ketma-ket takrorlansa
    for (let i = 0; i < 20; i++) await markProgress(app, { errors: ["jadval: invalid_grant"] });
    Date.now = () => base + 5 * 3600 * 1000;
    w = await watchStep(app);
    assert.ok(w.problems.includes("err:jadval"));
    assert.match(tg.sent(7).pop().body.text, /Ichki xato takrorlanyapti[\s\S]*invalid_grant/);
  } finally { Date.now = realNow; }
  await handleUpdate(app, cbq(7, "h"));
  assert.match(tg.last().text, /Ochiq muammolar: Ichki xato/);
});
