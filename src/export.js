// Jadval ma'lumotlari: har viloyat alohida varaq, "umumiy" — xulosa.
// Qatorlar sonlar bilan quriladi: Google Sheets API'ga to'g'ridan-to'g'ri, CSV (IMPORTDATA) uchun esa matnga aylantiriladi.
import { TABS, rname } from "./regions.js";
import { DAY, fmtDate, now } from "./util.js";

export const STATUSES = {
  yangi: "Yangi", yozish: "Yozish kerak", yozildi: "Yozildi", kelishildi: "Kelishildi", rad: "Rad etdi", manba: "Manba qilindi",
};
const SOURCES = { qidiruv: "Telegram qidiruvi", tavsiya: "O'xshash kanallar", papka: "Papka (addlist)", heshteg: "Heshteg", zanjir: "Zanjir (boshqa kanalda tilga olingan)", "qo'lda": "Qo'lda qo'shilgan", kinobot: "Kino bot tavsifi" };

const r1 = (n) => (n == null ? "" : Math.round(n * 10) / 10);
const txt = (s) => String(s ?? "").replace(/^[=+]+/, "").replace(/\r?\n/g, " "); // formula bo'lib qolmasin

export const HEADER = ["№", "Kanal", "Havola", "Kunlik postlar", "7 kunda postlar", "Oxirgi post", "O'rtacha ko'rishlar", "Faollik, % (ko'rish/obunachi)",
  "Obunachilar", "Haftalik o'sish", "Asl manba, %", "Shubhali (xarom) postlar, %", "Til", "Admin aloqasi", "Holat", "Qanday topilgan", "Topilgan sana", "Belgi"];
export const SUMMARY_HEADER = ["Viloyat", "Ish kanallari", "Faol (kuniga 1+ post)", "Jami kunlik postlar", "Eng faol kanal", "Havola"];

async function growthMap(db) {
  const day = Math.floor(now() / DAY);
  const rows = await db.all("SELECT username, day, subs FROM subs_hist WHERE day BETWEEN ? AND ?", day - 14, day - 7);
  const best = new Map();
  for (const r of rows) {
    const b = best.get(r.username);
    if (!b || r.day > b.day) best.set(r.username, r);
  }
  return best;
}

export function channelRow(c, i, old) {
  const t = now();
  const flags = [];
  if (c.closed) flags.push("yopiq/o'chirilgan");
  else if (!c.last_post_at || t - c.last_post_at > 30 * DAY) flags.push("o'lik (30 kundan beri post yo'q)");
  if (c.in_source) flags.push("📡 tezz ish manbasi");
  return [
    i + 1, txt(c.title || c.username), `https://t.me/${c.username}`, r1(c.ppd), c.posts_7d ?? "", fmtDate(c.last_post_at),
    c.avg_views ?? "", r1(c.engagement), c.subs ?? "", old && c.subs != null ? c.subs - old.subs : "",
    c.original == null ? "" : Math.round(c.original * 100), c.sample ? Math.round(((c.haram || 0) / c.sample) * 100) : "",
    c.lang || "", txt(c.admin ? c.admin.replace(/^\+/, "tel +") : ""), STATUSES[c.status] || c.status, SOURCES[c.source] || c.source || "",
    fmtDate(c.found_at), flags.join(", "),
  ];
}

/** Bitta viloyat varag'i (sarlavha bilan). */
export async function regionRows(db, slug, growth = null) {
  const list = await db.all("SELECT * FROM channels WHERE is_job=1 AND region=? ORDER BY closed, ppd DESC, avg_views DESC", slug);
  const g = growth || await growthMap(db);
  return [HEADER, ...list.map((c, i) => channelRow(c, i, g.get(c.username)))];
}

/** Xulosa varag'i. */
export async function summaryRows(db) {
  const per = await db.all(`SELECT region, COUNT(*) AS n, SUM(CASE WHEN ppd>=1 THEN 1 ELSE 0 END) AS active, SUM(COALESCE(ppd,0)) AS ppd
    FROM channels WHERE is_job=1 AND closed=0 GROUP BY region`);
  // SQLite: MAX() bilan guruhlashda boshqa ustunlar aynan o'sha (eng katta ppd li) qatordan olinadi
  const top = await db.all("SELECT region, username, title, MAX(ppd) AS ppd FROM channels WHERE is_job=1 AND closed=0 AND ppd IS NOT NULL GROUP BY region");
  const by = Object.fromEntries(per.map((r) => [r.region, r]));
  const topBy = {};
  for (const r of top) topBy[r.region] ||= r;
  const rows = [SUMMARY_HEADER];
  for (const r of TABS) {
    const s = by[r.slug] || {};
    const tp = topBy[r.slug];
    rows.push([rname(r.slug), s.n || 0, s.active || 0, r1(s.ppd || 0), tp ? txt(`${tp.title || tp.username} (${r1(tp.ppd)} post/kun)`) : "", tp ? `https://t.me/${tp.username}` : ""]);
  }
  const tot = await db.one(`SELECT COUNT(*) AS all_n, SUM(CASE WHEN checked_at IS NOT NULL THEN 1 ELSE 0 END) AS checked,
    SUM(CASE WHEN is_job=1 AND closed=0 THEN 1 ELSE 0 END) AS jobs, SUM(CASE WHEN checked_at IS NULL THEN 1 ELSE 0 END) AS queued FROM channels`);
  const kw = await db.one("SELECT COUNT(*) AS n, SUM(CASE WHEN last_run>0 THEN 1 ELSE 0 END) AS done FROM keywords");
  rows.push([], ["Umumiy holat"],
    ["Topilgan kanallar (jami)", tot.all_n || 0], ["Tekshirilgan", tot.checked || 0], ["Ish/vakansiya kanallari", tot.jobs || 0],
    ["Tekshirish navbatida", tot.queued || 0], ["Qidirilgan kalit so'zlar", `${kw.done || 0} / ${kw.n || 0}`],
    ["Yangilangan", fmtDate(now(), true)]);
  return rows;
}

export const DEAL_HEADER = ["№", "Kanal", "Havola", "Viloyat", "Kunlik postlar", "Admin aloqasi", "Holat", "Taklif matni (nusxalab yuboring)"];
export const DEFAULT_OFFER = "Assalomu alaykum! Men «Bizda ish uz» ish e'lonlari kanallari jamoasidanman. "
  + "«{kanal}» kanalingizni kuzatib boramiz — kuniga ~{kunlik} ta vakansiya chiqaryapsiz, juda foydali kanal. "
  + "Biz {viloyat} va butun O'zbekiston bo'yicha ish e'lonlari kanallarini yuritamiz va sizga hamkorlik taklif qilmoqchimiz. "
  + "Shartlarini gaplashib olsak bo'ladimi?";

/** Xodim uchun: postlari olinayotgan yoki gaplashilayotgan kanallar, avval kelishuvi yo'qlari. */
export async function dealRows(db) {
  const list = await db.all(`SELECT * FROM channels WHERE is_job=1 AND closed=0 AND (in_source=1 OR status IN ('yozish','yozildi','kelishildi'))
    ORDER BY status='kelishildi', in_source DESC, ppd DESC`);
  const tpl = db.get("offer_text") || DEFAULT_OFFER;
  return [DEAL_HEADER, ...list.map((c, i) => [
    i + 1, txt(c.title || c.username), `https://t.me/${c.username}`, rname(c.region) || "", r1(c.ppd),
    txt(c.admin ? c.admin.replace(/^\+/, "tel +") : ""), STATUSES[c.status] || c.status,
    txt(tpl.replaceAll("{kanal}", c.title || c.username).replaceAll("{kunlik}", String(Math.round(c.ppd || 0))).replaceAll("{viloyat}", rname(c.region) || "O'zbekiston")),
  ])];
}

/** Barcha varaqlar: [{slug, title, rows}]. */
export async function allTabs(db) {
  const g = await growthMap(db);
  const out = [{ slug: "umumiy", title: "Umumiy", rows: await summaryRows(db) }, { slug: "shartnoma", title: "Shartnoma", rows: await dealRows(db) }];
  for (const r of TABS) out.push({ slug: r.slug, title: rname(r.slug), rows: await regionRows(db, r.slug, g) });
  return out;
}

// ---------------------------------------------------------------- CSV (IMPORTDATA uchun)
/** O'nli sonlar vergul bilan (ru va en joylashuvda ham sana bo'lib qolmaydi). */
function cell(v) {
  if (v == null) return "";
  let s = typeof v === "number" ? String(v).replace(".", ",") : String(v);
  if (/[",\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}
export const toCsv = (rows) => rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
export const regionCsv = async (db, slug) => toCsv(slug === "shartnoma" ? await dealRows(db) : await regionRows(db, slug));
export const summaryCsv = async (db) => toCsv(await summaryRows(db));

export const TAB_SLUGS = ["umumiy", "shartnoma", ...TABS.map((r) => r.slug)];
export const tabTitle = (slug) => (slug === "umumiy" ? "Umumiy" : slug === "shartnoma" ? "Shartnoma" : rname(slug));
