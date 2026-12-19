// Ilova obyekti va har 30 soniyalik qadam.
import { DB } from "./db.js";
import { discoverStep } from "./discover.js";
import { sheetStep } from "./gsheets.js";
import { SERVICE, seedKeywords } from "./keywords.js";
import { botStep, measureStep, verifyRefs } from "./measure.js";
import { MT } from "./mt.js";
import { svcDigest } from "./offers.js";
import { svcSheetStep } from "./svcsheet.js";
import { ordersStep, ownStep } from "./orders.js";
import { Bot, kb } from "./tg.js";
import { markProgress, watchStep } from "./watch.js";
import { now } from "./util.js";

export const SCHEMA_VERSION = 9;

export async function makeApp(env, { fetchImpl = fetch, mtLib = null } = {}) {
  const db = new DB(env.DB);
  try { await db.load(); } catch { await db.migrate(); await db.load(); }
  const bot = new Bot(env.BOT_TOKEN, fetchImpl);
  const app = { env, db, bot, fetch: (...a) => fetchImpl(...a), mt: new MT(db, mtLib) };
  app.notify = async (text) => {
    const admin = db.get("admin_id");
    if (admin) { try { await bot.send(admin, text); } catch { /* */ } }
  };
  app.notifyKb = async (text, rows) => {
    const admin = db.get("admin_id");
    if (admin) { try { await bot.send(admin, text, { reply_markup: kb(rows) }); } catch { /* */ } }
  };
  return app;
}

/** Bazani tayyorlaydi (bir marta). */
export async function ensureSetup(app) {
  if (app.db.get("schema_v") === SCHEMA_VERSION) return;
  const prev = Number(app.db.get("schema_v") || 0);
  await app.db.migrate();
  await seedKeywords(app.db);
  if (prev && prev < 4) {
    // xizmatlar bo'limi qo'shildi: ilgari «ish kanali emas» deb 30 kunga qoldirilgan reklama kanallari qayta o'lchansin
    await app.db.run(`UPDATE channels SET next_check=0 WHERE is_job=0 AND (lower(title) LIKE '%reklam%' OR title LIKE '%еклам%' OR title LIKE '%ЕКЛАМ%'
      OR lower(title) LIKE '%ads%' OR lower(about) LIKE '%reklama%' OR lower(about) LIKE '%obunachi%' OR about LIKE '%еклам%')`);
  }
  if (prev && prev < 7) {
    // kino kanallar belgilanadi (o'xshash kanallar so'rash uchun) — qayta o'lchashda
    await app.db.run(`UPDATE channels SET next_check=0 WHERE is_job=0 AND closed=0 AND checked_at IS NOT NULL AND (lower(title) LIKE '%kino%'
      OR lower(title) LIKE '%film%' OR lower(title) LIKE '%serial%' OR lower(title) LIKE '%movie%' OR lower(username) LIKE '%kino%' OR title LIKE '%ино%')`);
  }
  if (prev && prev < 6) {
    // ilgari tekshirilgan kino kanallar o'z botlarini ko'rsatishi uchun qayta o'lchanadi
    await app.db.run(`UPDATE channels SET next_check=0 WHERE is_job=0 AND closed=0 AND (lower(title) LIKE '%kino%' OR lower(title) LIKE '%film%'
      OR lower(title) LIKE '%serial%' OR lower(title) LIKE '%movie%' OR title LIKE '%ино%' OR title LIKE '%ИНО%' OR lower(username) LIKE '%kino%')`);
  }
  if (prev && prev < 5) {
    // reklama tarqatish narxlari kerak emas — faqat odam qo'shish qoladi (kanallar o'zi o'chirilmaydi)
    await app.db.run("DELETE FROM offers WHERE kind<>'subs'");
    await app.db.run("UPDATE channels SET is_svc=0 WHERE is_svc=1 AND NOT EXISTS (SELECT 1 FROM offers o WHERE o.username=channels.username)");
    await app.db.run(`DELETE FROM keywords WHERE kind='xizmat' AND custom=0 AND q NOT IN (${SERVICE.map(() => "?").join(",")})`, ...SERVICE);
  }
  if (!app.db.get("export_key")) await app.db.set("export_key", randomCode(24));
  await app.db.set("schema_v", SCHEMA_VERSION);
}

export function randomCode(n = 8) {
  const a = "abcdefghijkmnpqrstuvwxyz23456789";
  const b = crypto.getRandomValues(new Uint8Array(n));
  return [...b].map((x) => a[x % a.length]).join("");
}

/** Bitta qadam: kanallarni o'lchash va (vaqti kelsa) Telegram qidiruvi. */
export async function step(app, n = 0) {
  await ensureSetup(app);
  const res = { n, at: now(), errors: [] };
  if (app.db.get("paused")) return { ...res, paused: true };
  try { res.measure = await measureStep(app, Number(app.db.get("measure_batch")) || 3); } catch (e) { res.errors.push("o'lchash: " + (e.message || e)); }
  try { res.refs = await verifyRefs(app, 20); } catch (e) { res.errors.push("tekshirish: " + (e.message || e)); }
  try { res.bots = await botStep(app, 2); } catch (e) { res.errors.push("botlar: " + (e.message || e)); }
  try { res.discover = await discoverStep(app); } catch (e) { res.errors.push("qidiruv: " + (e.message || e)); }
  try { res.sheet = await sheetStep(app); } catch (e) { res.errors.push("jadval: " + (e.message || e)); }
  try { res.svc = await svcSheetStep(app); } catch (e) { res.errors.push("xizmatlar jadvali: " + (e.message || e)); }
  try { res.digest = await svcDigest(app); } catch (e) { res.errors.push("xizmatlar xabari: " + (e.message || e)); }
  try { res.orders = await ordersStep(app, 2); } catch (e) { res.errors.push("sinov buyurtmalar: " + (e.message || e)); }
  if (n % 10 === 3) { try { res.own = await ownStep(app, 1); } catch (e) { res.errors.push("o'z kanallar: " + (e.message || e)); } }
  try { await markProgress(app, res); res.watch = await watchStep(app); } catch (e) { res.errors.push("kuzatuvchi: " + (e.message || e)); }
  if (n % 2880 === 5) {
    // kuniga bir marta: eski yozuvlarni tozalash
    try {
      const t = now();
      await app.db.run("DELETE FROM post_keys WHERE ts<?", t - 30 * 86400);
      await app.db.run("DELETE FROM subs_hist WHERE day<?", Math.floor(t / 86400) - 40);
      await app.db.run("DELETE FROM fsm WHERE at<?", t - 86400);
    } catch (e) { res.errors.push("tozalash: " + (e.message || e)); }
  }
  return res;
}
