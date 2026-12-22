// @tezz_ishbot uchun manba kanallar ro'yxati.
// tezz_ishbot har soatda o'z manbalarini yuboradi va javobda yaroqli kanallarni oladi.
import { saveOwn } from "./orders.js";
import { DAY, now } from "./util.js";

/** Manba bo'lishga yaroqli kanallar: faol ish kanali, asosan o'z postlari, xarom postlar kam, holati "rad" emas. */
export async function eligibleSources(db, t = now()) {
  const min = Number(db.get("src_min_ppd")) || 3;
  return db.all(
    `SELECT username, title, region, ppd FROM channels
     WHERE is_job=1 AND closed=0 AND ppd>=? AND last_post_at>=?
       AND (original IS NULL OR original>=0.5)
       AND (sample IS NULL OR sample=0 OR COALESCE(haram,0)*1.0/sample<0.05)
       AND status!='rad' AND region IS NOT NULL AND region!='noma'
     ORDER BY ppd DESC, avg_views DESC`, min, t - 2 * DAY);
}

/** POST /api/sources  {sources: ["username", ...]} → {channels: [...], rad: [...], agreed: [...]} */
export async function sourcesApi(app, body) {
  const { db } = app;
  const mine = [...new Set((Array.isArray(body?.sources) ? body.sources : []).map((u) => String(u).toLowerCase().replace(/^@/, "")).filter((u) => /^\w{4,32}$/.test(u)))];
  // username'lar bazada doim kichik harfda — PK bo'yicha qidiriladi (butun jadval o'qilmaydi)
  const stmts = [["UPDATE channels SET in_source=0 WHERE in_source=1"]];
  for (let i = 0; i < mine.length; i += 80) {
    const part = mine.slice(i, i + 80);
    stmts.push([`UPDATE channels SET in_source=1 WHERE username IN (${part.map(() => "?").join(",")})`, ...part]);
  }
  await db.batch(stmts);
  if (Array.isArray(body?.own)) await saveOwn(db, body.own);
  const channels = await eligibleSources(db);
  const rad = (await db.all("SELECT username FROM channels WHERE status='rad'")).map((r) => r.username);
  // kelishilgan kanallar — faolligidan qat'i nazar, albatta manba bo'ladi
  const agreed = await db.all("SELECT username, title, region, ppd FROM channels WHERE status='kelishildi' AND closed=0 ORDER BY ppd DESC");
  await db.set("src_synced", now());
  return { channels, rad, agreed };
}
