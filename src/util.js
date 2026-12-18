// Umumiy yordamchi funksiyalar.

export const now = () => Math.floor(Date.now() / 1000);
export const DAY = 86400;

const NAMED = { nbsp: "\u00a0", laquo: "«", raquo: "»", mdash: "—", ndash: "–", hellip: "…", quot: '"', apos: "'", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•", middot: "·", copy: "©", reg: "®" };
export function unescapeHtml(s) {
  return String(s || "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (all, n) => NAMED[n.toLowerCase()] ?? all)
    .replace(/&amp;/g, "&");
}
export const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const norm = (t) => String(t || "").replace(/[ʻʼ‘’`´]/g, "'").toLowerCase();

/** Tez 53-bitli xesh (cyrb53). */
export function hash53(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** Post matnining "barmoq izi": havola, username, raqamsiz belgilarsiz birinchi 300 harf. */
export function textKey(text) {
  const t = norm(text).replace(/https?:\/\/\S+|(?:t|telegram)\.me\/\S+|@\w+/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
  return t.length >= 60 ? hash53(t.slice(0, 300)) : null;
}

export function parseCount(s) {
  if (!s) return null;
  const m = /([\d.,]+)\s*([KM]?)/i.exec(String(s).trim());
  if (!m) return null;
  const n = parseFloat(m[1].replace(/,/g, m[2] ? "." : ""));
  return Math.round(n * ({ k: 1e3, m: 1e6 }[m[2].toLowerCase()] || 1));
}

export const fmtNum = (n) => (n == null ? "" : String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " "));

/** Unix vaqt -> "2026-12-18" (Toshkent vaqti). */
export function fmtDate(ts, withTime = false) {
  if (!ts) return "";
  const d = new Date((ts + 5 * 3600) * 1000).toISOString();
  return withTime ? d.slice(0, 16).replace("T", " ") : d.slice(0, 10);
}

export const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const W = "[\\p{L}\\p{N}_']";

/** So'z oxirida bo'sh joy bo'lsa — to'liq so'z; aks holda so'z boshi (qo'shimchalar bilan) mos keladi. */
export function wordRe(word) {
  let w = norm(word);
  const whole = w.endsWith(" ");
  w = w.trim();
  return new RegExp(`(?<!${W})${reEsc(w)}${whole ? `(?!${W})` : ""}`, "u");
}

/** Xarom sohalar (asosiy botdagi ro'yxat bilan bir xil). */
export const HALAL_WORDS = ["aroq", "vino ", "vinolar", "pivo", "spirtli", "алкоголь", "водка", "вино", "пиво", "бар ", "barmen", "бармен", "bukmeker", "букмекер", "kazino", "казино", "sport stavka", "ставки на спорт", "lotereya", "лотерея", "1xbet", "cho'chqa", "свинина", "свинин", "tungi klub", "ночной клуб", "hostes", "хостес", "eskort", "эскорт", "karaoke", "караоке", "massaj", "masaj", "массаж", "sauna", "сауна", "spa ", "spa-", "спа ", "spa-салон", "intim", "интим", "erotik", "эрот", "striptiz", "стриптиз", "raqqosa", "танцовщиц", "folbin", "fol ochish", "гадалка", "ekstrasens", "экстрасенс", "sehr", "магия", "kredit", "кредит", "mikroqarz", "микрозайм", "mikromoliya", "микрофинанс", "bank", "банк", "lombard", "ломбард", "nasiya foiz", "sigaret", "сигарет", "vape", "вейп", "kalyan", "кальян", "nos ", "tamaki", "табак", "to'yxona", "тойхона", "банкетный зал", "banket", "musiqa", "музык", "sug'urta", "sugurta", "страхов", "konsert", "концерт"];
const HALAL_RES = HALAL_WORDS.map(wordRe);
export const isHaram = (text) => { const t = norm(text); return HALAL_RES.some((re) => re.test(t)); };

export function looksRussian(text) {
  let cyr = 0, uz = 0, lat = 0;
  for (const ch of String(text || "").toLowerCase()) {
    if ((ch >= "а" && ch <= "я") || ch === "ё") cyr++;
    if ("ўқғҳ".includes(ch)) uz++;
    if (ch >= "a" && ch <= "z") lat++;
  }
  return { cyr, uz, lat };
}
