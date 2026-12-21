// O'z kanallarimiz (bizdaish yuboradi), ularning o'sishi va odam qo'shish xizmatlarini sinov buyurtma bilan tekshirish.
import { fetchPage } from "./tme.js";
import { fmtMoney, SVC_STATUSES } from "./offers.js";
import { DAY, esc, fmtDate, now } from "./util.js";

export const ORDER_DAYS = 7;          // natija shuncha kundan keyin hisoblanadi
const CHECK_EVERY = 6 * 3600;         // buyurtma berilgan kanal obunachilari shuncha vaqtda bir o'lchanadi

const tashDay = (t = now()) => new Date((t + 5 * 3600) * 1000).toISOString().slice(0, 10);
const cleanUser = (u) => String(u || "").toLowerCase().replace(/^@/, "").replace(/^https?:\/\/t\.me\//, "");

// ------------------------------------------------------------------ o'z kanallar
/** bizdaish yuborgan kanallar: [{username, title, subs}] — ro'yxat va bugungi obunachilar yoziladi. */
export async function saveOwn(db, list) {
  if (!Array.isArray(list)) return 0;
  const day = tashDay();
  const stmts = [];
  for (const c of list) {
    const u = cleanUser(c?.username);
    if (!/^[a-z]\w{3,31}$/.test(u)) continue;
    const subs = Number.isFinite(Number(c.subs)) && c.subs != null ? Math.round(Number(c.subs)) : null;
    const region = /^[a-z_]{3,20}$/.test(String(c.region || "")) ? c.region : null;
    stmts.push(["INSERT INTO own(username, title, subs, at, region) VALUES(?,?,?,?,?) ON CONFLICT(username) DO UPDATE SET title=excluded.title, subs=COALESCE(excluded.subs, own.subs), at=excluded.at, region=COALESCE(excluded.region, own.region)",
      u, String(c.title || "").slice(0, 120), subs, now(), region]);
    if (subs != null) stmts.push(["INSERT INTO own_subs(username, day, subs) VALUES(?,?,?) ON CONFLICT(username, day) DO UPDATE SET subs=excluded.subs", u, day, subs]);
  }
  await db.batch(stmts);
  return stmts.length;
}

/** Kanal obunachilari hozir (t.me sahifasidan). Bo'lmasa — null. */
export async function currentSubs(app, username) {
  try {
    const p = await fetchPage(username, { fetchImpl: app.fetch });
    return p.info?.subs ?? null;
  } catch { return null; }
}

async function snap(db, username, subs) {
  if (subs == null) return;
  await db.run("INSERT INTO own_subs(username, day, subs) VALUES(?,?,?) ON CONFLICT(username, day) DO UPDATE SET subs=excluded.subs", username, tashDay(), subs);
}

// ------------------------------------------------------------------ sinov buyurtmalar
export async function createOrder(app, { svc, target, qty, paid }) {
  const t = cleanUser(target);
  const base = (await currentSubs(app, t)) ?? (await app.db.one("SELECT subs FROM own WHERE username=?", t))?.subs ?? null;
  const r = await app.db.run("INSERT INTO orders(svc, target, qty, paid, at, base, cur, peak, checked_at) VALUES(?,?,?,?,?,?,?,?,?)",
    svc, t, qty, paid, now(), base, base, base, now());
  await snap(app.db, t, base);
  return { id: r.meta?.last_row_id, base };
}

/** Natija: keldi/qoldi va 1000 ta qolgan odamning haqiqiy narxi. */
export function orderResult(o) {
  if (o.base == null || o.peak == null) return null;
  const arrived = Math.max(0, o.peak - o.base);
  const kept = Math.max(0, (o.cur ?? o.peak) - o.base);
  return {
    arrived, kept,
    arrivedPct: o.qty ? Math.round((arrived / o.qty) * 100) : null,
    keptPct: arrived ? Math.round((kept / arrived) * 100) : 0,
    realPrice: kept && o.paid ? Math.round((o.paid / kept) * 1000) : null,
  };
}

export function verdict(o, r = orderResult(o)) {
  if (!r) return { code: null, text: "o'lchab bo'lmadi" };
  if (r.arrivedPct < 20) return { code: "yomon", text: "deyarli odam kelmadi — firibgar bo'lishi mumkin", fraud: true };
  if (r.arrivedPct >= 80 && r.keptPct >= 70) return { code: "yaxshi", text: "yaxshi" };
  return { code: "yomon", text: r.arrivedPct < 80 ? "va'da qilinganidan kam keldi" : "ko'pi chiqib ketdi" };
}

export const resultLine = (o) => {
  const r = orderResult(o);
  if (!r) return "o'lchanmadi";
  return `keldi ${r.arrived} (${r.arrivedPct ?? "—"}%), qoldi ${r.kept} (${r.keptPct}%)${r.realPrice ? `, 1000 ta qolgan odam — ${fmtMoney(r.realPrice)}` : ""}`;
};

/** Ochiq buyurtmalar: 6 soatda bir o'lchanadi, 7 kundan keyin natija chiqadi va xizmat holati yangilanadi. */
export async function ordersStep(app, limit = 2) {
  const { db } = app;
  if (now() < Number(db.get("tme_skip_until") || 0)) return { skipped: "t.me cheklovi" };
  const rows = await db.all("SELECT * FROM orders WHERE done_at IS NULL AND checked_at<=? ORDER BY checked_at LIMIT ?", now() - CHECK_EVERY, limit);
  const out = { checked: 0, done: 0 };
  for (const o of rows) {
    const subs = await currentSubs(app, o.target);
    const t = now();
    if (subs != null) {
      o.base ??= subs;
      o.cur = subs;
      o.peak = Math.max(o.peak ?? subs, subs);
      await snap(db, o.target, subs);
    }
    const finish = t - o.at >= ORDER_DAYS * DAY;
    await db.run("UPDATE orders SET base=?, cur=?, peak=?, checked_at=?, done_at=? WHERE id=?", o.base, o.cur, o.peak, t, finish ? t : null, o.id);
    out.checked++;
    if (finish) { out.done++; await finishOrder(app, { ...o, done_at: t }); }
  }
  return out;
}

async function finishOrder(app, o) {
  const { db } = app;
  const v = verdict(o);
  const ch = await db.one("SELECT svc_status FROM channels WHERE username=?", o.svc);
  // qo'lda «Firibgar» deb belgilangan bo'lsa — o'zgartirmaymiz
  if (v.code && ch && ch.svc_status !== "firibgar") {
    await db.run("UPDATE channels SET svc_status=?, svc_status_at=? WHERE username=?", v.code, now(), o.svc);
  }
  await db.run("UPDATE orders SET verdict=? WHERE id=?", v.code || "", o.id);
  const lines = [`🧪 <b>Sinov buyurtma natijasi</b> (${ORDER_DAYS} kun)`, "",
    `Xizmat: @${esc(o.svc)} → kanalim @${esc(o.target)}`,
    `Buyurtma: ${o.qty} ta, to'langan: ${fmtMoney(o.paid)}`,
    `Boshida: ${o.base ?? "—"} · eng ko'p: ${o.peak ?? "—"} · hozir: ${o.cur ?? "—"}`,
    `Natija: ${esc(resultLine(o))}`,
    `Baho: <b>${esc(v.text)}</b>${v.code ? ` → holat «${SVC_STATUSES[v.code]}»` : ""}`,
    "", "<i>Eslatma: shu kunlarda kanalga o'zi kelgan obunachilar ham hisobga kiradi.</i>"];
  const rows = [[["📢 Xizmat kartasi", `cd:${o.svc}`]]];
  if (v.fraud) rows.unshift([["🚫 Firibgar deb belgilash", `ss:${o.svc}:firibgar`]]);
  if (app.notifyKb) await app.notifyKb(lines.join("\n"), rows);
  else await app.notify(lines.join("\n"));
}

/** Xizmatning oxirgi tugagan sinovi (jadval ustuni uchun). */
export async function lastResults(db) {
  const rows = await db.all("SELECT * FROM orders WHERE done_at IS NOT NULL ORDER BY done_at");
  const m = new Map();
  for (const o of rows) m.set(o.svc, o);
  const open = await db.all("SELECT svc, COUNT(*) AS n FROM orders WHERE done_at IS NULL GROUP BY svc");
  const res = new Map();
  for (const [svc, o] of m) res.set(svc, `${fmtDate(o.done_at)}: ${resultLine(o)}`);
  for (const r of open) res.set(r.svc, [res.get(r.svc), `${r.n} ta sinov davom etyapti`].filter(Boolean).join("; "));
  return res;
}

export const ORDERS_HEADER = ["№", "Xizmat", "Kanalim", "Buyurtma (ta)", "To'langan (so'm)", "Berilgan sana", "Boshida obunachi", "Eng ko'p",
  "Hozir", "Keldi", "Keldi %", "Qoldi", "Qoldi %", "1000 ta qolgan odam narxi (so'm)", "Natija", "Kuzatuv"];

export async function orderRows(db) {
  const rows = await db.all("SELECT * FROM orders ORDER BY at DESC LIMIT 500");
  return [ORDERS_HEADER, ...rows.map((o, i) => {
    const r = orderResult(o);
    const v = o.done_at ? verdict(o, r).text : `kuzatilmoqda (${Math.min(ORDER_DAYS, Math.floor((now() - o.at) / DAY))}/${ORDER_DAYS} kun)`;
    return [i + 1, `https://t.me/${o.svc}`, `https://t.me/${o.target}`, o.qty, Math.round(o.paid || 0), fmtDate(o.at), o.base ?? "", o.peak ?? "", o.cur ?? "",
      r?.arrived ?? "", r?.arrivedPct ?? "", r?.kept ?? "", r ? r.keptPct : "", r?.realPrice ?? "", v, o.done_at ? "tugadi" : "davom etyapti"];
  })];
}

// ------------------------------------------------------------------ o'sish varag'i
export async function growthRows(db, days = 30) {
  const own = await db.all("SELECT username, title FROM own ORDER BY title");
  const from = tashDay(now() - (days - 1) * DAY);
  const hist = await db.all("SELECT username, day, subs FROM own_subs WHERE day>=? ORDER BY day", from);
  const dates = [...new Set(hist.map((h) => h.day))].sort().reverse();
  const by = new Map(hist.map((h) => [`${h.username}|${h.day}`, h.subs]));
  const orders = await db.all("SELECT target, svc, at, done_at FROM orders WHERE at>=?", now() - days * DAY);
  const head = ["Sana", ...own.map((o) => o.title || "@" + o.username), "Sinov buyurtmalar"];
  const rows = [head, ["Havola", ...own.map((o) => `https://t.me/${o.username}`), ""]];
  for (const d of dates) {
    const ord = orders.filter((o) => tashDay(o.at) === d).map((o) => `@${o.svc} → @${o.target}`).join(", ");
    rows.push([d, ...own.map((o) => {
      const v = by.get(`${o.username}|${d}`);
      if (v == null) return "";
      const prev = dates[dates.indexOf(d) + 1];
      const p = prev ? by.get(`${o.username}|${prev}`) : null;
      return p != null ? `${v} (${v - p >= 0 ? "+" : ""}${v - p})` : v;
    }), ord]);
  }
  if (!own.length) rows.push(["Kanallar ro'yxati @tezz_ishbot'dan har soatda keladi."]);
  return rows;
}

/** Bizdaish ma'lumot yubormasa ham: o'z kanallarimiz kuniga bir marta t.me orqali o'lchanadi. */
export async function ownStep(app, limit = 1) {
  const { db } = app;
  if (now() < Number(db.get("tme_skip_until") || 0)) return { skipped: "t.me cheklovi" };
  const rows = await db.all("SELECT o.username FROM own o WHERE NOT EXISTS (SELECT 1 FROM own_subs s WHERE s.username=o.username AND s.day=?) LIMIT ?", tashDay(), limit);
  let n = 0;
  for (const { username } of rows) {
    const subs = await currentSubs(app, username);
    if (subs != null) { await snap(db, username, subs); n++; }
    else await snap(db, username, (await db.one("SELECT subs FROM own WHERE username=?", username))?.subs ?? null);
  }
  return { measured: n };
}

// ------------------------------------------------------------------ bir admin — bir nechta xizmat
const contactKeys = (s) => String(s || "").split(/[,;]+/).map((x) => x.trim().toLowerCase().replace(/^@/, ""))
  .map((x) => (/^\+?[\d\s()-]{9,20}$/.test(x) ? x.replace(/\D/g, "").slice(-9) : x))
  .filter((x) => x && (/^\d{9}$/.test(x) || (/^[a-z]\w{3,31}$/.test(x) && !x.endsWith("bot"))));

/** username → {siblings: [...], firib: [...]} — aloqa (admin/telefon) bir xil bo'lgan boshqa xizmatlar. */
export async function adminGroups(db) {
  const rows = await db.all(`SELECT c.username, c.admin, c.svc_status, GROUP_CONCAT(o.contacts, ',') AS contacts FROM channels c
    LEFT JOIN offers o ON o.username=c.username WHERE c.is_svc=1 GROUP BY c.username`);
  const status = new Map(rows.map((r) => [r.username, r.svc_status]));
  const byKey = new Map();
  const keysOf = new Map();
  for (const r of rows) {
    const keys = new Set(contactKeys([r.contacts, r.admin].filter(Boolean).join(",")).filter((k) => k !== r.username.toLowerCase()));
    keysOf.set(r.username, keys);
    for (const k of keys) { if (!byKey.has(k)) byKey.set(k, new Set()); byKey.get(k).add(r.username); }
  }
  const out = new Map();
  for (const [u, keys] of keysOf) {
    const sib = new Set();
    for (const k of keys) for (const x of byKey.get(k)) if (x !== u) sib.add(x);
    // aloqa sifatida boshqa xizmat kanalining o'zi ko'rsatilgan bo'lsa ham — bir guruh
    for (const k of keys) if (status.has(k) && k !== u) sib.add(k);
    if (sib.size) out.set(u, { siblings: [...sib].sort(), firib: [...sib].filter((x) => status.get(x) === "firibgar") });
  }
  return out;
}

// ------------------------------------------------------------------ adminga xabar
export const DEFAULT_SVC_MSG = [
  "Assalomu alaykum! {kanal} kanalingizdagi odam qo'shish xizmati bo'yicha yozyapman. Kanalimga jonli obunachi kerak.",
  "1) Hozir 1000 ta odam narxi qancha? (e'londa {narx} deb ko'rsatilgan)",
  "2) Odamlar qaysi bot(lar) orqali keladi — majburiy obunami yoki zayavka? Botlaringizda kuniga nechta foydalanuvchi bor?",
  "3) Kuniga nechta odam qo'shiladi, buyurtma necha kunda tugaydi?",
  "4) Eng kam buyurtma qancha? Avval 1000 ta bilan sinab ko'rsam bo'ladimi?",
  "5) Chiqib ketganlar o'rniga qayta qo'shib berasizmi (kafolat), necha kun ichida?",
  "6) To'lov qanday: oldindan to'liqmi yoki bo'lib-bo'lib?",
].join("\n");

export function svcMessage(db, o) {
  const tpl = db.get("svc_msg_text") || DEFAULT_SVC_MSG;
  return tpl.replace(/\{kanal\}/g, "@" + o.username).replace(/\{narx\}/g, o.price ? `1000 tasi ${fmtMoney(o.price)}` : "narx");
}

export { cleanUser, tashDay };
