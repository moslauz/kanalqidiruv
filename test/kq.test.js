import assert from "node:assert/strict";
import test from "node:test";
import { makeApp, step } from "../src/app.js";
import { handleUpdate } from "../src/bot.js";
import { discoverStep } from "../src/discover.js";
import { regionCsv, summaryCsv } from "../src/export.js";
import { measureChannel, metrics, verifyRefs } from "../src/measure.js";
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
  constructor() { this.ready = true; this.calls = []; this.error = null; this.result = []; }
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
  // xodim jadvalda «Holat» ni o'zgartirgan — bazaga o'tadi
  g.sheetValues = [{ values: [["№", "Kanal", "Havola", "x", "x", "x", "x", "x", "x", "x", "x", "x", "x", "x", "Holat"], ["1", "Toshkent ish", "https://t.me/toshkent_ish", "", "", "", "", "", "", "", "", "", "", "", "Kelishildi"]] }];
  const r1 = await sheetStep(app2);
  assert.equal(r1.synced, true);
  assert.equal(r1.pulled, 1);
  assert.equal((await app2.db.one("SELECT status FROM channels WHERE username='toshkent_ish'")).status, "kelishildi");
  // botda keyinroq o'zgartirilsa — jadvaldagi eski qiymat ustidan yozmaydi
  await app2.db.run("UPDATE channels SET status='rad', status_at=? WHERE username='toshkent_ish'", now() + 5);
  await app2.db.set("sheet_synced", now() - 3601);
  assert.equal((await sheetStep(app2)).pulled, 0);
  assert.equal((await app2.db.one("SELECT status FROM channels WHERE username='toshkent_ish'")).status, "rad");
  g.sheetValues = [];

  // eski jadvalda «Shartnoma» varag'i yo'q — qo'shiladi
  g.titles = create0().sheets.map((x) => x.properties.title).filter((t) => t !== "Shartnoma");
  await app2.db.set("sheet_synced", 0);
  await sheetStep(app2);
  const add = g.calls.filter((c) => c[1] === "S1:batchUpdate").pop()[2].requests.filter((r) => r.addSheet);
  assert.deepEqual(add.map((r) => r.addSheet.properties.title), ["Shartnoma"]);
  // bezak versiyasi eskirgan — barcha varaqlarga «Holat» ro'yxati qo'llanadi
  await app2.db.set("sheet_fmt", 1);
  g.titles = null;
  await app2.db.set("sheet_synced", 0);
  await sheetStep(app2);
  const fmt = g.calls.filter((c) => c[1] === "S1:batchUpdate").pop()[2].requests;
  assert.equal(fmt.filter((r) => r.setDataValidation).length, 17);
  assert.equal(app2.db.get("sheet_fmt"), 2);
  g.titles = null;

  // jadval o'chirilgan bo'lsa — yangisi yaratiladi
  g.missing = true;
  await app2.db.set("sheet_synced", 0);
  assert.ok((await sheetStep(app2)).created);

  // ruxsat bekor qilingan
  g.refreshOk = false;
  await app2.db.set("g_access", null);
  await app2.db.set("sheet_synced", 0);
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
