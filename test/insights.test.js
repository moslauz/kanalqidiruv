// Raqiblar hisoboti va odam qo'shish xizmatlari reytingi.
import assert from "node:assert/strict";
import test from "node:test";
import { makeApp, ensureSetup } from "../src/app.js";
import { competitorReport, priceRanking, weeklyCompetitors } from "../src/insights.js";
import { saveOwn } from "../src/orders.js";
import { DAY, now } from "../src/util.js";
import { FakeTelegram, FakeTme, makeEnv, makeFetch } from "./helpers.js";

test("raqiblar: bizning o'rin, eng tez o'sganlar, g'ayritabiiy sakrash", async () => {
  const a = await makeApp(makeEnv(), { fetchImpl: makeFetch(new FakeTme(), new FakeTelegram()) });
  await ensureSetup(a);
  const t = now(), d = Math.floor(t / DAY);
  const ch = [["ishnamangan", 20000, 19000], ["namangan_vakansiya", 12000, 6000], ["bizda_ish_uz_namangan", 9000, 8500], ["kichik_ish", 800, 790]];
  for (const [u, subs, old] of ch) {
    await a.db.run("INSERT INTO channels(username, title, region, is_job, subs, found_at) VALUES(?,?,?,1,?,?)", u, u, "namangan", subs, t);
    await a.db.run("INSERT INTO subs_hist(username, day, subs) VALUES(?,?,?)", u, d - 7, old);
    await a.db.run("INSERT INTO subs_hist(username, day, subs) VALUES(?,?,?)", u, d, subs);
  }
  await saveOwn(a.db, [{ username: "bizda_ish_uz_namangan", title: "Bizda ish Namangan", subs: 9000, region: "namangan" }]);
  const r = await competitorReport(a.db);
  assert.match(r, /Bizning o'rnimiz[\s\S]*Namangan: @bizda_ish_uz_namangan — <b>3-o'rin<\/b>[\s\S]*oldingi: @namangan_vakansiya — 3 000 ta ko'p/);
  assert.match(r, /Eng tez o'sganlar[\s\S]*@namangan_vakansiya \(Namangan[^)]*\) — \+6 000 \(100%\)/);
  assert.match(r, /G'ayritabiiy tez o'sish[\s\S]*@namangan_vakansiya — 100% hafta/);
  assert.ok(!/G'ayritabiiy[^<]*<\/b>[^<]*\n(• [^\n]*\n)*• @kichik_ish/.test(r) && !r.split("🚀")[1].split("<i>")[0].includes("kichik_ish"), "1000 dan kichik kanal belgilanmaydi");
});

test("xizmatlar reytingi: ishonch balli va juda arzonlar ogohlantiriladi", async () => {
  const a = await makeApp(makeEnv(), { fetchImpl: makeFetch(new FakeTme(), new FakeTelegram()) });
  await ensureSetup(a);
  const t = now();
  const svc = [["yaxshi_odam", 120000, "yaxshi", 8000], ["oddiy_odam", 100000, "yangi", 3000], ["arzon_bot", 30000, "yangi", 300], ["boshqa_odam", 110000, "yangi", 2000]];
  for (const [u, price, st, subs] of svc) {
    await a.db.run("INSERT INTO channels(username, title, is_svc, svc_status, subs, found_at) VALUES(?,?,1,?,?,?)", u, u, st, subs, t);
    await a.db.run("INSERT INTO offers(id, username, post_id, kind, audience, price, post_date, first_seen, last_seen) VALUES(?,?,1,'subs','yopiq',?,?,?,?)",
      `${u}:1:subs:yopiq`, u, price, t - DAY, t - 40 * DAY, t);
  }
  const r = await priceRanking(a.db);
  assert.equal(r.list[0].username, "yaxshi_odam", "sinalgan, biroz qimmatroq bo'lsa ham birinchi");
  assert.equal(r.list[1].username, "oddiy_odam");
  const bot = r.list.find((x) => x.username === "arzon_bot");
  assert.ok(bot.trust.score < 40 && bot.trust.why.some((w) => /juda arzon/.test(w)));
  assert.equal(r.list.at(-1).username, "arzon_bot", "arzon, lekin shubhali — pastda");
  assert.ok(r.list.find((x) => x.username === "yaxshi_odam").trust.score >= 80);
  assert.match(r.text, /Bozor o'rtachasi: 110 000 so'm[\s\S]*1 ta xizmat bozordan 60%\+ arzon/);
});

test("haftalik hisobot faqat dushanba 10:00 dan keyin, haftada bir marta", async () => {
  const tg = new FakeTelegram();
  const a = await makeApp(makeEnv(), { fetchImpl: makeFetch(new FakeTme(), tg) });
  await ensureSetup(a);
  await a.db.set("admin_id", 555);
  await a.db.run("INSERT INTO channels(username, title, region, is_job, subs, found_at) VALUES('ishnamangan','x','namangan',1,5000,?)", now());
  const real = Date.now;
  try {
    Date.now = () => Date.UTC(2026, 11, 21, 6, 0); // dushanba 11:00 Toshkent
    assert.equal(await weeklyCompetitors(a), 1);
    assert.equal(await weeklyCompetitors(a), 0);
    Date.now = () => Date.UTC(2026, 11, 22, 6, 0); // seshanba
    await a.db.set("comp_week", null);
    assert.equal(await weeklyCompetitors(a), 0);
  } finally { Date.now = real; }
  assert.ok(tg.calls.some((c) => c.method === "sendMessage" && /Raqib ish kanallari/.test(c.body?.text || "")));
});
