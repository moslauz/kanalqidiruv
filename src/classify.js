// Kanal turini aniqlash: ish/vakansiya kanalimi, tili, admin aloqasi. Hammasi kalit so'zlar bilan (AI'siz, bepul).
import { isHaram, looksRussian, norm, W } from "./util.js";

// Vakansiya postiga xos belgilar (o'zbekcha lotin/kirill va ruscha).
const JOB_SIGNS = [
  /vakans|вакан/, /ishga\s+(?:taklif|olinadi|qabul|marhamat)|ишга\s+(?:таклиф|олинади|қабул)/, /ish\s*joyi|иш\s*жойи/, /ish\s*vaqti|иш\s*вақти|график\s+работ|режим\s+работ/,
  /maosh|маош|oylik|ойлик|ish\s*haqi|иш\s*ҳақи|зарплат|з\/п|оклад|оплат[аы]/, /xodim|ходим|ishchi|ишчи|сотрудник|работник/,
  /talab(?:lar)?\s*:|талаб|требовани|требуется|требуются/, /kerak\b|керак|нужен|нужна|нужны/, /tajriba|тажриба|опыт\s+работ/,
  /murojaat|мурожаат|обращаться|звоните|резюме|rezyume/, /(?:\+?998|\b9\d)[\s-]?\d{2}[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}/,
  /sotuvchi|haydovchi|oshpaz|ofitsiant|kassir|buxgalter|operator|menejer|farrosh|qorovul|usta\b|продав|водител|повар|официант|кассир|бухгалтер|менеджер|охранник/,
];
// Nom yoki tavsifda ish kanaliga ishora.
const TITLE_RE = new RegExp(`(?<!${W})(?:ish|иш|vakansiya|vakansiyalar|вакансии|вакансия|работа|rabota|ishbor|ish_bor|ishchi|kadr|кадр|job|jobs|hr|bandlik|бандлик|ishlar|ishga)(?!${W})|vakans|вакан|ishbor|ish_?elon|rabota|ишбор`, "u");

/** Bitta post vakansiyaga o'xshaydimi (kamida 3 ta belgi). */
export function jobPost(text) {
  const t = norm(text);
  if (t.length < 60) return false;
  let n = 0;
  for (const re of JOB_SIGNS) if (re.test(t)) n++;
  return n >= 3;
}

/**
 * Ish kanalimi: postlarning qanchasi vakansiya. Nom/tavsifda ish so'zi bo'lsa chegara pastroq.
 * {isJob: 1|0, score}
 */
export function jobScore({ title = "", about = "", username = "", posts = [] }) {
  const texts = posts.filter((p) => (p.text || "").length >= 60);
  const jobs = texts.filter((p) => jobPost(p.text)).length;
  const score = texts.length ? jobs / texts.length : 0;
  const named = TITLE_RE.test(norm(`${title} ${username.replace(/_/g, " ")} ${username}`)) || TITLE_RE.test(norm(about));
  let isJob = 0;
  if (texts.length >= 3 && score >= 0.4) isJob = 1;
  else if (named && texts.length >= 2 && score >= 0.2) isJob = 1;
  else if (named && jobs >= 1 && texts.length < 3) isJob = 1;
  return { isJob, score: Math.round(score * 100) / 100, sample: texts.length };
}

/** "uz", "ru" yoki "uz/ru". */
export function langOf(texts) {
  let cyr = 0, uz = 0, lat = 0;
  for (const t of texts) { const c = looksRussian(t); cyr += c.cyr; uz += c.uz; lat += c.lat; }
  const ruShare = cyr && !uz ? cyr / (cyr + lat) : 0;
  if (ruShare > 0.7) return "ru";
  if (ruShare > 0.3 || (cyr > lat * 0.5 && !uz)) return "uz/ru";
  return "uz";
}

/** Shubhali (xarom sohalar) postlar soni. */
export const haramCount = (texts) => texts.filter(isHaram).length;

/** Tavsifdagi aloqa: @username'lar (kanalning o'zidan boshqa) va telefonlar. */
export function contactsIn(about, self = "") {
  const t = String(about || "");
  const users = [];
  for (const m of t.matchAll(/(?<![\w@.])@([A-Za-z]\w{3,31})\b/g)) {
    const u = m[1];
    if (u.toLowerCase() !== self.toLowerCase() && !users.includes("@" + u)) users.push("@" + u);
  }
  for (const m of t.matchAll(/(?:https?:\/\/)?t\.me\/([A-Za-z]\w{3,31})(?![\w/])/gi)) {
    const u = "@" + m[1];
    if (m[1].toLowerCase() !== self.toLowerCase() && !users.some((x) => x.toLowerCase() === u.toLowerCase())) users.push(u);
  }
  const phones = [];
  for (const m of t.matchAll(/(?:\+?998[\s-]?)?\(?(\d{2})\)?[\s-]?(\d{3})[\s-]?(\d{2})[\s-]?(\d{2})(?!\d)/g)) {
    const p = `+998${m[1]}${m[2]}${m[3]}${m[4]}`;
    if (!phones.includes(p)) phones.push(p);
  }
  return { users, phones };
}
