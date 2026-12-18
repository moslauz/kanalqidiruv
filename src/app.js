// Ilova obyekti va har 30 soniyalik qadam.
import { DB } from "./db.js";
import { discoverStep } from "./discover.js";
import { sheetStep } from "./gsheets.js";
import { seedKeywords } from "./keywords.js";
import { measureStep, verifyRefs } from "./measure.js";
import { MT } from "./mt.js";
import { Bot } from "./tg.js";
import { now } from "./util.js";

export const SCHEMA_VERSION = 2;

export async function makeApp(env, { fetchImpl = fetch, mtLib = null } = {}) {
  const db = new DB(env.DB);
  try { await db.load(); } catch { await db.migrate(); await db.load(); }
  const bot = new Bot(env.BOT_TOKEN, fetchImpl);
  const app = { env, db, bot, fetch: (...a) => fetchImpl(...a), mt: new MT(db, mtLib) };
  app.notify = async (text) => {
    const admin = db.get("admin_id");
    if (admin) { try { await bot.send(admin, text); } catch { /* */ } }
  };
  return app;
}

/** Bazani tayyorlaydi (bir marta). */
export async function ensureSetup(app) {
  if (app.db.get("schema_v") === SCHEMA_VERSION) return;
  await app.db.migrate();
  await seedKeywords(app.db);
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
  try { res.refs = await verifyRefs(app, 10); } catch (e) { res.errors.push("tekshirish: " + (e.message || e)); }
  try { res.discover = await discoverStep(app); } catch (e) { res.errors.push("qidiruv: " + (e.message || e)); }
  try { res.sheet = await sheetStep(app); } catch (e) { res.errors.push("jadval: " + (e.message || e)); }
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
