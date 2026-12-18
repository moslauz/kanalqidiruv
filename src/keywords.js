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

// kanalga jonli odam qo'shish xizmatlari (asosan kino botlar majburiy obunasi orqali; faqat Telegram)
export const SERVICE = [
  "odam qo'shish", "odam qoshish", "obunachi qo'shish", "jonli obunachi", "jonli odam", "kanalga odam", "kanalga obunachi",
  "majburiy obuna", "majburiy azolik", "zayavka qo'shish", "zayafka qo'shish", "kino bot majburiy obuna", "kino botga kanal ulash",
  "kino bot odam", "kino bot obunachi", "botga kanal ulash", "aktiv obunachi", "uzbek obunachi", "reklama xizmati", "reklama narxlari",
  "живые подписчики", "подписчики узбекистан", "обязательная подписка", "одам қўшиш", "обуначи қўшиш",
];

// kino botlar va kino kanallar: botlar tavsifida egasining kanali bo'ladi, odam qo'shish xizmatlari asosan o'sha yerda
export const KINO = [
  "kino bot", "kinobot", "kino botlar", "kino kod", "kodli kino", "kod orqali kino", "kino kodlari", "kino kodi", "uzbek kino", "o'zbek kino",
  "o'zbekcha kino", "uzbekcha kino", "tarjima kino", "tarjima kinolar", "world kino", "kinochi", "kinochi bot", "uzmovi", "uzmovi bot", "uz movie",
  "uzmovie", "movie bot", "film bot", "filmlar", "kino olami", "kino dunyosi", "kino zal", "kino premyera", "premyera kinolar", "yangi kinolar",
  "kino yuklash", "kino yuklab olish", "kino izlash", "kino qidirish", "kino top", "kino uz", "kinolar", "kino tv", "hd kino", "kino hd",
  "uzbek tilida kino", "o'zbek tilida kinolar", "turk seriallari", "turk serial", "hind kino", "hind kinolar", "koreys serial", "dorama uzbek",
  "anime uzbek", "anime bot", "multfilm", "multfilmlar", "multfilm bot", "serial bot", "seriallar", "jangari kino", "fantastik kino",
  "ujas kino", "qo'rqinchli kino", "komediya kino", "kino_uz", "tasix kino", "kino portal", "kinomania", "kino baza", "kino arxiv",
  "кино бот", "узбек кино", "таржима кино", "кинолар", "узбекча кино", "кино код", "фильмы на узбекском",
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
  for (const q of SERVICE) push(q, "xizmat");
  for (const q of KINO) push(q, "kino");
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
