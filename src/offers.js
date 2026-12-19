// Kanalga odam qo'shuvchi xizmatlar: postlardan narxlarni ajratib olish (AI'siz, qoidalar bilan).
// Faqat jonli odam: nakrutka (bot/soxta obunachi, ko'rish/reaksiya qo'shish) chiqarib tashlanadi.
import { contactsIn, jobPost } from "./classify.js";
import { DAY, norm, now } from "./util.js";

const NUM = "\\d{1,3}(?:[ \\u00a0.,]\\d{3})+(?!\\d)|\\d+(?:[.,]\\d+)?";
const K_UNIT = "k|к|ming|минг|тыс\\.?|тысяч";
const ZAY = "za[yj]a[vf]k|заявк|заявк|зайавк";
const PEOPLE = `odam|obunachi|a'?zo|follower|member|подписчик|обуначи|одам|участник|${ZAY}|foydalanuvchi|jonli\\b|живых\\b`;
const QTY_RE = new RegExp(`(?<![\\d.,])(${NUM})\\s*(${K_UNIT})?\\s*(?:ta|та|dona|шт\\.?)?\\s*(?:(?:jonli|aktiv|active|real|живых|реальных|haqiqiy|o'zbek|uzbek|ўзбек)\\s+)*(?:${PEOPLE})`, "u");
const PRICE_RE = new RegExp(`(${NUM})\\s*(${K_UNIT}|mln|млн|million|миллион|so'?m|сум|сўм|uzs|\\$|usd|dollar|доллар)?`, "gu");
const PLAIN_TIER_RE = new RegExp(`^\\W*(${NUM})\\s*(${K_UNIT})?\\s*(?:ta|та)?\\s*[-–—:=]\\s*(${NUM})`, "u");

const SVC_RE = /odam|obunachi|a'?zo|подписчик|обуначи|одам|za[yj]a[vf]k|заявк|reklama|реклама|рассылк|rassilka|tarqatish/;
// tayyor (zayavkasi yig'ilgan) kanal sotuvi — odam qo'shish emas
const READY_RE = /ta[yi]y?or\w*\s+(?:za[yj]a[vf]k\w*\s+)?kanal|ta[yi]y?or\w*\s+za[yj]a[vf]k|готов\w*\s+(?:канал|заявк)|kanal\w*\s+sot(?:ish|iladi|amiz|uv)|продаж\w*\s+канал|продам\s+канал/;
const AD_RE = /reklama|реклама|рассылк|rassilka|tarqatish|post|e'lon/;
const PRICE_WORD_RE = /narx|нарх|цена|стоимост|price|so'?m|uzs|сум|сўм|\$/;
const OTHER_NET_RE = /instagram|insta\b|инстаграм|youtube|ютуб|tik\s*tok|тикток|facebook|vk\b/;
// nakrutka: soxta/bot obunachilar, ko'rish va reaksiya "qo'shish"
const FAKE_RE = /nakrutk|накрутк|bot\s*obunachi|bot\s*odam|oflayn|offline|оффлайн|офлайн|фейк|soxta|ботов|(?:ko'rish|prosmotr|просмотр|reaksiya|реакци|layk|лайк)\w*\s+(?:qo'sh|qosh|nakrut|накрут)/;
const LIVE_RE = /jonli|aktiv|актив|real\b|реальн|живы|haqiqiy|majburiy|обязательн|za[yj]a[vf]k|заявк|nakrutka\s+emas|не\s+накрутк/;
const CLOSED_RE = /yopiq|za[yj]a[vf]k|заявк|закрыт/;
const OPEN_RE = /ochiq|открыт|public|публичн/;

/** "1 800 000" → 1800000, "1.5" → 1.5, "300.000" → 300000 */
const OPERATORS = /^\+998(?:20|33|50|55|61|62|65|66|67|69|71|73|74|75|76|77|78|79|88|90|91|93|94|95|97|98|99)/;

export function parseNum(s) {
  const t = String(s).trim();
  if (/^\d{1,3}(?:[ \u00a0.,]\d{3})+$/.test(t)) return Number(t.replace(/[ \u00a0.,]/g, ""));
  return parseFloat(t.replace(",", "."));
}

/** Son + birlik → so'm (yoki null). "150ming" → 150000, "1.5 mln" → 1500000, "300.000 ming" → 300000. */
export function money(numStr, unit, usdRate = 12800) {
  let v = parseNum(numStr);
  if (!isFinite(v)) return null;
  const u = (unit || "").toLowerCase();
  if (/^(k|к|ming|минг|тыс|тысяч)/.test(u)) { if (v < 1000) v *= 1000; }
  else if (/^(mln|млн|million|миллион)/.test(u)) { if (v < 1000) v *= 1e6; }
  else if (/^(\$|usd|dollar|доллар)/.test(u)) v *= usdRate;
  return Math.round(v);
}

const qtyOf = (numStr, unit) => {
  let v = parseNum(numStr);
  if (unit && v < 1000) v *= 1000;
  return Math.round(v);
};

/** Matndagi birinchi narx (≥ min so'm). */
function firstPrice(s, usdRate, min = 1000) {
  for (const m of s.matchAll(PRICE_RE)) {
    const v = money(m[1], m[2], usdRate);
    if (v != null && v >= min) return v;
  }
  return null;
}

/**
 * Bitta postni tahlil qiladi. Xizmat posti bo'lmasa — null.
 * {subs: [{method, audience, price, tiers}], ads: [{where, price, tiers, reach}], min_qty, speed, warnings, conditions, contacts}
 * subs.price — 1000 ta odam narxi, ads.price — 1 ta reklama narxi (so'm).
 */
export function parseOffer(text, { self = "", usdRate = 12800, viaBot: botHint = false } = {}) {
  const raw = String(text || "");
  const t = norm(raw);
  if (t.length < 30 || !SVC_RE.test(t)) return null;
  const fakePost = FAKE_RE.test(t) && !LIVE_RE.test(t);
  if (fakePost) return null;
  // odamlar bot (ko'pincha kino bot) majburiy obunasi orqali keladimi
  const viaBot = botHint || /majburiy|обязательн|kanal\s+ulash|bot\w*\s+(?:orqali|ga\s+ulash)|botimiz|botida|бот\w*\s+(?:орқали|через)|через\s+бот/.test(t);
  const methodOf = (closed) => (closed ? (viaBot ? "Zayavka (bot orqali)" : "Zayavka") : viaBot ? "Majburiy obuna (bot orqali)" : "Odam qo'shish");
  const lines = t.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const subs = new Map();
  const ads = [];
  let section = "";
  let reach = null;
  for (const line of lines) {
    if (OTHER_NET_RE.test(line)) continue; // faqat Telegram
    if (READY_RE.test(line)) { section = "tayyor"; continue; }
    if (section === "tayyor") {
      // tayyor kanal narxlari tugab, yangi "qo'shib beramiz" bo'limi boshlansa — davom etamiz
      if (!/\d/.test(line) && /qo'?sh|qosh|ulash|добав|jonli/.test(line)) section = "";
      else continue;
    }
    const r = /(?:umumiy\s+)?(?:odamlar[i]?|obunachilar[i]?|foydalanuvchilar[i]?|a'?zolar[i]?|аудитори\w*|подписчик\w*|обуначилар\w*)\s*(?:soni)?\s*[:\-–—]?\s*(\d{1,3}(?:[ .,]\d{3})+|\d+)\s*(k|к|ming|минг|тыс)?\s*\+?/u.exec(line);
    if (r && !QTY_RE.test(line.replace(r[0], ""))) { const v = qtyOf(r[1], r[2]); if (v >= 500) reach = Math.max(reach || 0, v); }
    let m = QTY_RE.exec(line);
    let qty = null, rest = "";
    if (m) { qty = qtyOf(m[1], m[2]); rest = line.slice(m.index + m[0].length); }
    else if ((m = PLAIN_TIER_RE.exec(line)) && /odam|obunachi|a'?zo|подписчик|обуначи|одам|zayavka|заявк/.test(section + " " + t.slice(0, 300))) {
      qty = qtyOf(m[1], m[2]); rest = line.slice(m.index + m[0].length - m[3].length);
    }
    if (qty != null && qty >= 100) {
      if (FAKE_RE.test(line) && !LIVE_RE.test(line)) continue;
      const price = firstPrice(rest, usdRate);
      if (price) {
        const per1000 = Math.round((price / qty) * 1000);
        if (per1000 >= 5000 && per1000 <= 5_000_000) {
          const audience = CLOSED_RE.test(line) ? "yopiq" : OPEN_RE.test(line) ? "ochiq" : section;
          const key = audience || "";
          const g = subs.get(key) || { method: methodOf(audience === "yopiq"), audience: audience || "", tiers: [] };
          g.tiers.push({ qty, price });
          subs.set(key, g);
          continue;
        }
      }
    }
    // sarlavha qatori: keyingi narxlar qaysi kanal turi uchun
    // "jonli odam va zayavka qo'shamiz", "zayavka ham qo'shamiz" — sarlavha emas
    if (!/\d{3}/.test(line.replace(/\d{1,3}(?:[ .,]\d{3})+/g, "")) && !/\bva\b|\bham\b|\bи\b|ҳам/.test(line)) {
      if (CLOSED_RE.test(line)) section = "yopiq";
      else if (OPEN_RE.test(line)) section = "ochiq";
    }
    // reklama tarqatish: "1 ta reklama tarqatish narxi 150 000 uzs"
    if (AD_RE.test(line) && PRICE_WORD_RE.test(line) && !QTY_RE.test(line) && !/vakansiya|ish\s+e'?lon|вакансi|ишга\s+олиш|rezyume|резюме/.test(line)) {
      const n = /(\d+)\s*(?:ta|та)\s*(?:reklama|реклама|post|пост|e'lon)/.exec(line);
      const cnt = n ? Math.max(1, Number(n[1])) : 1;
      const after = n ? line.slice(n.index + n[0].length) : line;
      const price = firstPrice(after, usdRate, 5000);
      if (price && price / cnt <= 50_000_000) {
        const where = /\bbot|botda|botga|бот/.test(line) || (/\bbot|botda|botga|бот/.test(t) && !/kanal\w*\s+(?:post|reklama)/.test(line)) ? "Botda tarqatish" : "Kanalda post";
        ads.push({ where, n: cnt, price: Math.round(price / cnt), total: price });
      }
    }
  }
  const subList = [...subs.values()].map((g) => {
    const tiers = g.tiers.sort((a, b) => a.qty - b.qty);
    const base = tiers.find((x) => x.qty >= 1000) || tiers[tiers.length - 1];
    return { ...g, tiers, price: Math.round((base.price / base.qty) * 1000) };
  });
  const adGroups = new Map();
  for (const a of ads) {
    const g = adGroups.get(a.where) || { where: a.where, tiers: [], reach };
    g.tiers.push({ n: a.n, price: a.total });
    adGroups.set(a.where, g);
  }
  const adList = [...adGroups.values()].map((g) => ({ ...g, price: Math.min(...g.tiers.map((x) => Math.round(x.price / x.n))) }));
  if (!subList.length && !adList.length) return null;
  // faqat reklama narxi bo'lsa — kanal/bot auditoriyasiga reklama ekani ko'rinsin (ish e'loni joylash narxi emas)
  if (!subList.length && !/kanal\w*\s+(?:reklama|рекламa)|reklama\w*\s+(?:kanal|bot)|obunachi|odam(?:lar)?i?\s+soni|auditoriya|аудитори|подписчик|обуначи|ko'?rish|просмотр|botda|botga|tarqatish/.test(t)) return null;
  // ish e'loni (masalan, "SMM menejer kerak, oylik 5 mln") — xizmat emas
  if (!subList.length && jobPost(raw)) return null;

  const min = new RegExp(`(?:minimum|minumum|minimal|min\\.|минимум|eng\\s+kam|kamida)\\D{0,25}(${NUM})\\s*(${K_UNIT})?`, "u").exec(t);
  const speedLine = lines.find((l) => /tezl(?:ik|ig)|скорост|sutkada|в\s*сутки|в\s*день|soatiga|в\s*час/.test(l) && /\d/.test(l))
    || lines.find((l) => /kuniga/.test(l) && /\d/.test(l) && !QTY_RE.test(l));
  const warnings = [];
  if (/oldindan\s+(?:to'?lov|tolov|pul|100|to'?liq)|to'?lov\s+oldindan|предоплат|100\s*%\s*(?:to'lov|оплат)/.test(t)) warnings.push("oldindan to'lov");
  if (subList.some((s) => s.price < 40000)) warnings.push("juda arzon — bot bo'lishi mumkin");
  const conditions = [];
  if (/kafolat|garant|гарант|refill|qayta\s+to'ldir|kamaysa|отпис\w*\s+(?:восстан|компенс)/.test(t.replace(/@\w+|t\.me\/\S+/g, ""))) conditions.push("kafolat bor");
  if (/kanal\s+turiga\s+qarab|в\s+зависимости\s+от\s+(?:тематик|канал)/.test(t)) conditions.push("narx kanal turiga qarab o'zgaradi");
  const no = lines.find((l) => /qabul\s+qilinmaydi|qo'shib\s+bermay|bermaymiz|не\s+принима|не\s+работаем/.test(l));
  if (no) conditions.push("cheklov: " + no.replace(/[^\p{L}\p{N}\s,+.'-]/gu, "").trim().slice(0, 80));
  if (/doimiy\s+ishlash|chegirma|скидк|ulgurji|оптом/.test(t)) conditions.push("doimiy mijozga chegirma");
  const c = contactsIn(raw, self);
  const contacts = [...new Map([...c.users.filter((u) => !/bot$/i.test(u)), ...c.phones.filter((p) => OPERATORS.test(p))].map((x) => [x.toLowerCase(), x])).values()].slice(0, 3);
  return {
    subs: subList, ads: adList,
    min_qty: min ? qtyOf(min[1], min[2]) : null,
    speed: speedLine ? speedLine.replace(/[^\p{L}\p{N}\s,+.'-]/gu, "").trim().slice(0, 80) : "",
    warnings, conditions, contacts,
  };
}

export const tiersText = (tiers, kind) => tiers.map((x) => (kind === "subs" ? `${fmtK(x.qty)} — ${fmtMoney(x.price)}` : `${x.n} ta — ${fmtMoney(x.price)}`)).join("; ");
const fmtK = (n) => (n >= 1000 && n % 1000 === 0 ? `${n / 1000}k` : String(n));
export const fmtMoney = (n) => (n == null ? "" : String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ") + " so'm");

/**
 * Kanal postlaridan narxlarni bazaga yozadi. Narx o'zgarsa yoki yangi xizmat topilsa — voqea saqlanadi.
 * Qaytaradi: topilgan narx guruhlari soni.
 */
export async function saveOffers(db, username, posts, { viaBot = false } = {}) {
  const usdRate = Number(db.get("usd_rate")) || 12800;
  const t = now();
  const found = [];
  for (const p of posts.slice(-40)) {
    if (!p.text) continue;
    const o = parseOffer(p.text, { self: username, usdRate, viaBot });
    if (!o) continue;
    const common = { post_id: p.id, post_date: p.date || null, min_qty: o.min_qty, speed: o.speed,
      warnings: o.warnings.join(", "), conditions: o.conditions.join(", "), contacts: o.contacts.join(", ") };
    // faqat odam qo'shish narxlari (reklama tarqatish kerak emas)
    for (const s of o.subs) found.push({ ...common, id: `${username}:${p.id}:subs:${s.audience}`, kind: "subs", method: s.method, audience: s.audience, price: s.price, tiers: tiersText(s.tiers, "subs"), reach: null });
  }
  // qayta o'qilgan postdan narx endi chiqmasa (post tahrirlangan yoki qoida aniqlashtirilgan) — eski qator olib tashlanadi
  const seenIds = posts.slice(-40).filter((p) => p.text && p.id != null).map((p) => p.id);
  const keep = new Set(found.map((f) => f.id));
  if (seenIds.length) {
    const stale = (await db.all(`SELECT id FROM offers WHERE username=? AND post_id IN (${seenIds.map(() => "?").join(",")})`, username, ...seenIds))
      .map((r) => r.id).filter((id) => !keep.has(id));
    if (stale.length) await db.batch(stale.map((id) => ["DELETE FROM offers WHERE id=?", id]));
  }
  if (!found.length) return 0;
  const old = new Map((await db.all("SELECT id, price FROM offers WHERE username=?", username)).map((r) => [r.id, r.price]));
  const events = db.get("svc_events") || [];
  const stmts = [];
  for (const f of found) {
    const prev = old.get(f.id);
    if (prev == null) {
      if (!old.size) events.push({ type: "new", username, kind: f.kind, price: f.price });
    } else if (prev !== f.price) events.push({ type: "change", username, kind: f.kind, from: prev, price: f.price });
    stmts.push([`INSERT INTO offers(id, username, post_id, kind, method, audience, price, tiers, min_qty, speed, reach, conditions, warnings, contacts, post_date, first_seen, last_seen)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET prev_price=CASE WHEN offers.price<>excluded.price THEN offers.price ELSE offers.prev_price END,
        changed_at=CASE WHEN offers.price<>excluded.price THEN excluded.last_seen ELSE offers.changed_at END,
        method=excluded.method, price=excluded.price, tiers=excluded.tiers, min_qty=excluded.min_qty, speed=excluded.speed, reach=excluded.reach,
        conditions=excluded.conditions, warnings=excluded.warnings, contacts=excluded.contacts, post_date=excluded.post_date, last_seen=excluded.last_seen`,
    f.id, username, f.post_id, f.kind, f.method, f.audience, f.price, f.tiers, f.min_qty, f.speed, f.reach, f.conditions, f.warnings, f.contacts, f.post_date, t, t]);
  }
  await db.batch(stmts);
  await db.set("svc_events", events.slice(-50));
  return found.length;
}

/** Kunlik xabar: yangi xizmatlar va narx o'zgarishlari (soat 9 dan keyin, kuniga bir marta). */
export async function svcDigest(app) {
  const { db } = app;
  const events = db.get("svc_events") || [];
  const local = new Date((now() + 5 * 3600) * 1000);
  const day = local.toISOString().slice(0, 10);
  if (!events.length || db.get("svc_digest_day") === day || local.getUTCHours() < 9) return 0;
  const lines = ["💰 <b>Odam qo'shish xizmatlari — yangiliklar</b>", ""];
  const news = events.filter((e) => e.type === "new");
  const changes = events.filter((e) => e.type === "change");
  const kindText = (k) => (k === "subs" ? "1000 ta odam" : "1 ta reklama");
  if (news.length) {
    lines.push(`🆕 Yangi xizmatlar: ${news.length}`);
    for (const e of news.slice(0, 10)) lines.push(`• @${e.username} — ${kindText(e.kind)}: ${fmtMoney(e.price)}`);
    lines.push("");
  }
  if (changes.length) {
    lines.push("🔁 Narx o'zgardi:");
    for (const e of changes.slice(0, 10)) lines.push(`• @${e.username} — ${kindText(e.kind)}: ${fmtMoney(e.from)} → ${fmtMoney(e.price)} ${e.price < e.from ? "⬇️" : "⬆️"}`);
  }
  await app.notify(lines.join("\n").trim());
  await db.set("svc_events", []);
  await db.set("svc_digest_day", day);
  return events.length;
}

export const SVC_STATUSES = { yangi: "Yangi", boglanildi: "Bog'lanildi", yaxshi: "Sinaldi — yaxshi", yomon: "Sinaldi — yomon", firibgar: "Firibgar" };
export const OLD_DAYS = 90;
export const isOld = (o) => o.post_date && now() - o.post_date > OLD_DAYS * DAY;
