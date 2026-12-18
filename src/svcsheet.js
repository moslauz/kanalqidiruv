// Kanalga jonli odam qo'shish xizmatlari (asosan kino botlar orqali): alohida Google jadval (narxlar), xodim «Holat»ni yuritadi.
import { api, GError } from "./gsheets.js";
import { fmtMoney, isOld, SVC_STATUSES } from "./offers.js";
import { DAY, fmtDate, now } from "./util.js";

const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
const txt = (s) => String(s ?? "").replace(/^[=+]+/, "").replace(/\r?\n/g, " ");
const q = (title) => `'${title.replace(/'/g, "''")}'`;

export const SUBS_HEADER = ["№", "Xizmat", "Havola", "Admin / aloqa", "Usul", "Kanal turi", "1000 ta odam narxi (so'm)", "Barcha narxlar",
  "Eng kam buyurtma", "Tezlik", "Shartlar", "Ogohlantirish", "Narx posti", "Post sanasi", "Topilgan", "Holat"];
export const GUIDE_ROWS = [
  ["Qo'llanma"],
  ["Bu jadvalni «Kanal qidiruv» boti o'zi to'ldiradi: Telegram'dan kanalga jonli odam qo'shuvchi xizmatlarni (asosan kino bot adminlari) topadi va narx postlarini o'qiydi."],
  ["Faqat jonli odam: «nakrutka», bot/soxta obunachi, ko'rish/reaksiya sotuvchi postlar olinmaydi. Reklama tarqatish va tayyor (zayavkasi yig'ilgan) kanal sotuvi olinmaydi. Faqat Telegram."],
  ["Narxlar 1000 ta odamga hisoblangan va arzondan qimmatga tartiblangan (masalan, «100 ta — 12 000 so'm» → 1000 tasi 120 000 so'm)."],
  ["Usullar: Majburiy obuna (bot orqali) — odamlar kino botdan majburiy a'zolik orqali ochiq kanalingizga keladi; Zayavka (bot orqali) — yopiq kanalingizga qo'shilish so'rovi bilan keladi; Odam qo'shish — boshqa usul (post ichida aytilmagan)."],
  ["«Holat» ustunini o'zingiz tanlang: Bog'lanildi, Sinaldi — yaxshi, Sinaldi — yomon, Firibgar. Bot uni eslab qoladi; «Firibgar» lar ro'yxat oxiriga tushadi."],
  ["Ehtiyot bo'ling: narxlar xizmatlar e'lon qilganidek. Oldindan katta summa to'lamang — avval kichik buyurtma (1000 ta) bilan sinab ko'ring va odamlar chiqib ketmayotganini 3–7 kun kuzating."],
  ["«Ogohlantirish»: juda arzon (1000 tasi 40 000 so'mdan past) — bot bo'lishi mumkin; eski narx — post 90 kundan eski; narx o'zgardi — avvalgi narx ko'rsatiladi."],
  ["Jadval har soatda yangilanadi. Yangi xizmat yoki narx o'zgarishi haqida bot kuniga bir marta xabar beradi."],
];

const statusOrder = (s) => (s === "firibgar" ? 2 : s === "yomon" ? 1 : 0);

/** Har kanal va narx turi bo'yicha eng yangi post narxi. */
export async function latestOffers(db, kind) {
  const rows = await db.all(`SELECT o.*, c.title, c.admin, c.subs, c.avg_views, c.svc_status, c.found_at, c.closed FROM offers o
    JOIN channels c ON c.username=o.username WHERE o.kind=? AND c.is_svc=1`, kind);
  const best = new Map();
  for (const r of rows) {
    const k = `${r.username}|${kind === "subs" ? r.audience : r.method}`;
    const b = best.get(k);
    if (!b || (r.post_date || 0) > (b.post_date || 0)) best.set(k, r);
  }
  return [...best.values()].sort((a, b) => statusOrder(a.svc_status) - statusOrder(b.svc_status) || a.closed - b.closed || a.price - b.price);
}

function warn(o) {
  const w = o.warnings ? [o.warnings] : [];
  if (isOld(o)) w.push(`eski narx (${Math.floor((now() - o.post_date) / DAY)} kun oldin)`);
  if (o.prev_price && o.prev_price !== o.price) w.push(`narx o'zgardi: ${fmtMoney(o.prev_price)} → ${fmtMoney(o.price)}`);
  if (o.closed) w.push("kanal yopilgan");
  return w.join("; ");
}
const contact = (o) => txt([o.contacts, o.admin].filter(Boolean).join(", ").split(/,\s*/).filter((x, i, a) => x && a.indexOf(x) === i).slice(0, 3)
  .map((x) => (x.startsWith("+") ? "tel " + x : x)).join(", "));
const postUrl = (o) => (o.post_id ? `https://t.me/${o.username}/${o.post_id}` : "");
const AUD = { yopiq: "Yopiq (zayavka)", ochiq: "Ochiq", "": "" };

export async function subsRows(db) {
  const list = await latestOffers(db, "subs");
  return [SUBS_HEADER, ...list.map((o, i) => [
    i + 1, txt(o.title || o.username), `https://t.me/${o.username}`, contact(o), o.method || "", AUD[o.audience] ?? o.audience,
    Math.round(o.price), txt(o.tiers), o.min_qty || "", txt(o.speed), txt(o.conditions), txt(warn(o)), postUrl(o),
    fmtDate(o.post_date), fmtDate(o.first_seen), SVC_STATUSES[o.svc_status] || SVC_STATUSES.yangi,
  ])];
}

export async function svcTabs(db) {
  return [
    { slug: "subs", title: "Obunachi qo'shish", rows: await subsRows(db) },
    { slug: "guide", title: "Qo'llanma", rows: GUIDE_ROWS },
  ];
}

const WIDTHS = {
  subs: [40, 200, 220, 160, 170, 120, 120, 260, 90, 160, 220, 240, 220, 95, 95, 130],
  guide: [1000],
};

function formatTab(t, sheetId) {
  const out = [{ repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: 1, green: 0.95, blue: 0.85 }, wrapStrategy: "WRAP" } }, fields: "userEnteredFormat(textFormat,backgroundColor,wrapStrategy)" } }];
  WIDTHS[t.slug].forEach((px, c) => out.push({ updateDimensionProperties: { range: { sheetId, dimension: "COLUMNS", startIndex: c, endIndex: c + 1 }, properties: { pixelSize: px }, fields: "pixelSize" } }));
  if (t.slug === "guide") {
    out.push({ repeatCell: { range: { sheetId, startColumnIndex: 0, endColumnIndex: 1 }, cell: { userEnteredFormat: { wrapStrategy: "WRAP" } }, fields: "userEnteredFormat.wrapStrategy" } });
    return out;
  }
  const col = t.rows[0].indexOf("Holat");
  out.push({ setDataValidation: { range: { sheetId, startRowIndex: 1, startColumnIndex: col, endColumnIndex: col + 1 },
    rule: { condition: { type: "ONE_OF_LIST", values: Object.values(SVC_STATUSES).map((v) => ({ userEnteredValue: v })) }, showCustomUi: true, strict: false } } });
  return out;
}

export async function createSvcSheet(app) {
  const tabs = await svcTabs(app.db);
  const d = await api(app, "POST", SHEETS, {
    properties: { title: "Odam qo'shish xizmatlari — narxlar", locale: "en_US", timeZone: "Asia/Tashkent" },
    sheets: tabs.map((t, i) => ({ properties: { sheetId: i, title: t.title, index: i, gridProperties: { frozenRowCount: t.slug === "guide" ? 0 : 1 } } })),
  });
  const requests = [];
  tabs.forEach((t, i) => requests.push(...formatTab(t, i)));
  await api(app, "POST", `${SHEETS}/${d.spreadsheetId}:batchUpdate`, { requests });
  await app.db.set("svc_sheet_id", d.spreadsheetId);
  await app.db.set("svc_tabs_v", 2);
  await app.db.set("svc_sheet_url", d.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${d.spreadsheetId}/edit`);
  await writeTabs(app, d.spreadsheetId, tabs);
  return app.db.get("svc_sheet_url");
}

/** Jadvalda xodim tanlagan «Holat»ni bazaga o'qiydi (Havola ustuni bo'yicha). */
export async function pullSvcStatuses(app, id, tabs) {
  const p = new URLSearchParams();
  for (const t of tabs.filter((x) => x.slug !== "guide")) p.append("ranges", `${q(t.title)}!A1:Z`);
  const d = await api(app, "GET", `${SHEETS}/${id}/values:batchGet?${p}`);
  const byLabel = new Map(Object.entries(SVC_STATUSES).map(([code, label]) => [label.toLowerCase(), code]));
  const lastSync = Number(app.db.get("svc_sheet_synced") || 0);
  const cur = new Map((await app.db.all("SELECT username, svc_status, svc_status_at FROM channels WHERE is_svc=1")).map((r) => [r.username.toLowerCase(), r]));
  const changed = new Map();
  for (const vr of d.valueRanges || []) {
    const rows = vr.values || [];
    if (!rows.length) continue;
    const head = rows[0].map((h) => String(h).trim());
    const hi = head.indexOf("Havola"), si = head.indexOf("Holat");
    if (hi < 0 || si < 0) continue;
    for (const r of rows.slice(1)) {
      const m = /t\.me\/(\w+)/i.exec(String(r[hi] || ""));
      const code = byLabel.get(String(r[si] || "").trim().toLowerCase());
      if (!m || !code) continue;
      const c = cur.get(m[1].toLowerCase());
      if (!c || c.svc_status === code || (c.svc_status_at || 0) > lastSync) continue;
      // bir kanal ikki qatorda bo'lsa — «yangi» dan farqli tanlov ustun
      if (code !== "yangi" || !changed.has(c.username)) changed.set(c.username, code);
    }
  }
  await app.db.batch([...changed].map(([u, code]) => ["UPDATE channels SET svc_status=?, svc_status_at=? WHERE username=?", code, now(), u]));
  return changed.size;
}

/** Endi kerak bo'lmagan varaq («Reklama tarqatish») — bot o'zi yaratgan, bir marta olib tashlanadi. */
async function dropOldTabs(app, id) {
  if (app.db.get("svc_tabs_v") === 2) return;
  const meta = await api(app, "GET", `${SHEETS}/${id}?fields=sheets.properties(sheetId,title)`);
  const old = (meta.sheets || []).filter((x) => x.properties.title === "Reklama tarqatish");
  if (old.length) await api(app, "POST", `${SHEETS}/${id}:batchUpdate`, { requests: old.map((x) => ({ deleteSheet: { sheetId: x.properties.sheetId } })) });
  await app.db.set("svc_tabs_v", 2);
}

async function writeTabs(app, id, tabs) {
  await api(app, "POST", `${SHEETS}/${id}/values:batchClear`, { ranges: tabs.map((t) => q(t.title)) });
  await api(app, "POST", `${SHEETS}/${id}/values:batchUpdate`, {
    valueInputOption: "USER_ENTERED",
    data: tabs.map((t) => ({ range: `${q(t.title)}!A1`, values: t.rows.map((r) => (r.length ? r : [""])) })),
  });
  await app.db.set("svc_sheet_synced", now());
}

/** Xizmatlar jadvalini yangilaydi (yo'q bo'lsa — yaratadi). */
export async function syncSvcSheet(app) {
  const id = app.db.get("svc_sheet_id");
  try {
    if (!id) return { created: await createSvcSheet(app) };
    await dropOldTabs(app, id);
    const pulled = await pullSvcStatuses(app, id, await svcTabs(app.db));
    await writeTabs(app, id, await svcTabs(app.db));
    await app.db.set("svc_error", null);
    return { synced: true, pulled };
  } catch (e) {
    if (e instanceof GError && e.missing && id) {
      await app.db.set("svc_sheet_id", null);
      return { created: await createSvcSheet(app) };
    }
    await app.db.set("svc_error", { at: now(), message: e.message });
    throw e;
  }
}

/** Har qadamda: Google ulangan va xizmat topilgan bo'lsa, sheet_sync_min daqiqada bir yangilaydi. */
export async function svcSheetStep(app) {
  const { db } = app;
  if (!db.get("g_refresh")) return { skipped: "Google ulanmagan" };
  const every = (Number(db.get("sheet_sync_min")) || 60) * 60;
  if (now() - Number(db.get("svc_sheet_synced") || 0) < every || now() - (db.get("svc_error")?.at || 0) < 600) return { skipped: "vaqti emas" };
  if (!db.get("svc_sheet_id") && !(await db.one("SELECT 1 AS x FROM channels WHERE is_svc=1 LIMIT 1"))) return { skipped: "xizmat hali topilmadi" };
  return syncSvcSheet(app);
}
