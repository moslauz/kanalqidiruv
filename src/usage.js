// D1 kunlik o'qish limiti nazorati: o'z o'qishlarimizni sanash, tejamkor rejim, favqulodda holat.
// Cloudflare bepul tarifida butun akkaunt uchun kuniga 5 mln qator o'qish; 00:00 UTC (Toshkent 05:00) da yangilanadi.

export const LIMIT_RE = /daily row (read|write) limit|exceeded D1/i;
export const isLimitErr = (e) => LIMIT_RE.test(String(e?.message || e || ""));

export const utcDay = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
/** Keyingi limit yangilanishi (00:00 UTC) + 2 daqiqa zaxira, ms. */
export function nextReset(t = Date.now()) {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) + 120_000;
}

export const DEFAULT_BUDGET = 1_000_000;
export const budgetOf = (db) => Number(db.get("db_budget")) || DEFAULT_BUDGET;

/** 0 — oddiy, 1 — ogohlantirish (≥60%), 2 — tejamkor rejim (≥80%). */
export function usageLevel(reads, budget) {
  const r = (reads || 0) / budget;
  return r >= 0.8 ? 2 : r >= 0.6 ? 1 : 0;
}

export const fmtK = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + " mln" : Math.round((n || 0) / 1000) + " ming");

/** Bazasiz, to'g'ridan-to'g'ri Telegram API orqali xabar (baza yopiq bo'lganda). */
export async function tgDirect(token, method, body) {
  if (!token) return null;
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    return await r.json();
  } catch {
    return null;
  }
}

/** Limit tugaganda kelgan xabarga qisqa javob (Telegram qayta yubormasligi uchun so'rov baribir 200 bilan yopiladi). */
export async function limitReply(token, update, text) {
  const cq = update?.callback_query;
  if (cq) return tgDirect(token, "answerCallbackQuery", { callback_query_id: cq.id, text, show_alert: true });
  const m = update?.message;
  if (m && m.chat?.type === "private") return tgDirect(token, "sendMessage", { chat_id: m.chat.id, text });
  return null;
}

export const LIMIT_TEXT_ADMIN = "⚠️ Bugungi baza limiti tugadi. Kanal qidiruv soat 05:00 da (Toshkent vaqti) o'zi tiklanadi va ishni davom ettiradi.";
