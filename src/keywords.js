// Telegram qidiruvi uchun kalit so'zlar: joy nomi × ish so'zi (lotin — o'zbekcha, kirill — ruscha).
import { PLACES } from "./regions.js";

const UZ_TERMS = ["{p} ish", "{p} ish bor", "{p} vakansiya", "{p} ish e'lonlari", "{p} ishchi kerak", "ish {p}"];
const RU_TERMS = ["работа {p}", "вакансии {p}", "{p} иш"];
const GENERAL = [
  "ish bor", "ish e'lonlari", "vakansiyalar", "vakansiya uz", "ish kerak", "ishchi kerak", "xodim kerak", "ish izlayman",
  "ish bozori", "bandlik", "ish o'rinlari", "kunlik ish", "qurilish ish", "haydovchi ish", "sotuvchi kerak", "oshpaz kerak",
  "IT vakansiya", "ish uz", "rabota uz", "работа узбекистан", "вакансии узбекистан", "иш бор", "иш эълонлари", "ishbor uz",
  "ish topish", "yarim stavka", "masofaviy ish", "o'qituvchi kerak", "hamshira kerak", "kuryer kerak",
];

/** Barcha avtomatik kalit so'zlar: [{q, kind}] (kind — viloyat slug'i yoki "umumiy"). */
export function generateKeywords() {
  const out = [];
  const seen = new Set();
  const push = (q, kind) => {
    const k = q.toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push({ q, kind }); }
  };
  for (const q of GENERAL) push(q, "umumiy");
  for (const [slug, p] of Object.entries(PLACES)) {
    for (const place of p.lat) for (const t of UZ_TERMS) push(t.replace("{p}", place), slug);
    for (const place of p.cyr) for (const t of RU_TERMS) push(t.replace("{p}", place), slug);
  }
  return out;
}

/** Bazaga yangi kalit so'zlarni qo'shadi (borlari o'zgarmaydi). */
export async function seedKeywords(db) {
  const list = generateKeywords();
  await db.batch(list.map((k) => ["INSERT OR IGNORE INTO keywords(q, kind) VALUES(?, ?)", k.q, k.kind]));
  return list.length;
}
