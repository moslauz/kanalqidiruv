// Google Sheets: botdan Google hisobini ulash (OAuth), jadvalni yaratish va har soatda yangilash.
// Ruxsat faqat "drive.file": bot faqat o'zi yaratgan fayllarni ko'radi va o'zgartiradi.
import { allTabs, STATUSES } from "./export.js";
import { now } from "./util.js";

export const SCOPE = "https://www.googleapis.com/auth/drive.file";
const AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";

export class GError extends Error {
  constructor(msg, { revoked = false, missing = false } = {}) {
    super(msg);
    this.revoked = revoked; // ruxsat bekor qilingan — qayta ulash kerak
    this.missing = missing; // jadval o'chirilgan — yangisi yaratiladi
  }
}

export const redirectUri = (app) => `${app.env.PUBLIC_URL}/oauth/google`;

/** Google'ga kirish havolasi (state — bir martalik kod). */
export async function authUrl(app, state) {
  const p = new URLSearchParams({
    client_id: app.db.get("g_client_id"), redirect_uri: redirectUri(app), response_type: "code", scope: SCOPE,
    access_type: "offline", prompt: "consent", include_granted_scopes: "true", state,
  });
  return `${AUTH}?${p}`;
}

async function tokenRequest(app, params) {
  const r = await app.fetch(TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: app.db.get("g_client_id"), client_secret: app.db.get("g_client_secret"), ...params }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const code = d.error || r.status;
    if (code === "invalid_grant") throw new GError("Google ruxsati bekor qilingan yoki eskirgan — qayta ulang.", { revoked: true });
    if (code === "invalid_client" || code === "unauthorized_client") throw new GError("Client ID yoki Client secret noto'g'ri.", { revoked: true });
    throw new GError(`Google xatosi: ${d.error_description || code}`);
  }
  return d;
}

/** OAuth kodi → refresh token. */
export async function exchangeCode(app, code) {
  const d = await tokenRequest(app, { code, grant_type: "authorization_code", redirect_uri: redirectUri(app) });
  if (!d.refresh_token) throw new GError("Google uzoq muddatli ruxsat bermadi — qayta urinib ko'ring.");
  await app.db.set("g_refresh", d.refresh_token);
  await app.db.set("g_access", { token: d.access_token, exp: now() + (d.expires_in || 3600) - 120 });
  await app.db.set("g_error", null);
}

async function accessToken(app) {
  const a = app.db.get("g_access");
  if (a?.token && a.exp > now()) return a.token;
  const d = await tokenRequest(app, { refresh_token: app.db.get("g_refresh"), grant_type: "refresh_token" });
  await app.db.set("g_access", { token: d.access_token, exp: now() + (d.expires_in || 3600) - 120 });
  return d.access_token;
}

export async function api(app, method, url, body) {
  const token = await accessToken(app);
  const r = await app.fetch(url, {
    method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (r.status === 404) throw new GError("Jadval topilmadi (o'chirilgan bo'lishi mumkin)", { missing: true });
  if (r.status === 401) { await app.db.set("g_access", null); throw new GError("Google ruxsati eskirdi — keyingi safar yangilanadi"); }
  if (r.status === 403 && /storage|quota/i.test(JSON.stringify(d))) throw new GError("Google Drive xotirasi to'la — joy bo'shating.");
  if (!r.ok) throw new GError(`Google Sheets xatosi ${r.status}: ${d.error?.message || ""}`.trim());
  return d;
}

const COL_WIDTHS = [40, 230, 250, 90, 90, 95, 110, 140, 95, 95, 85, 130, 55, 230, 110, 170, 95, 200];

/** Yangi jadval: har viloyat alohida varaq, birinchi qator qotirilgan va qalin. */
export async function createSheet(app) {
  const tabs = await allTabs(app.db);
  const d = await api(app, "POST", SHEETS, {
    properties: { title: "Ish kanallari — O'zbekiston", locale: "en_US", timeZone: "Asia/Tashkent" },
    sheets: tabs.map((t, i) => ({ properties: { sheetId: i, title: t.title, index: i, gridProperties: { frozenRowCount: 1 } } })),
  });
  const requests = [];
  tabs.forEach((t, i) => requests.push(...formatTab(t, i)));
  await api(app, "POST", `${SHEETS}/${d.spreadsheetId}:batchUpdate`, { requests });
  await app.db.set("sheet_fmt", FMT_V);
  await app.db.set("sheet_id", d.spreadsheetId);
  await app.db.set("sheet_url", d.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${d.spreadsheetId}/edit`);
  await writeTabs(app, d.spreadsheetId, tabs);
  return app.db.get("sheet_url");
}

const FMT_V = 2;
const WIDTHS = { umumiy: [200, 110, 150, 150, 320, 250], shartnoma: [40, 220, 240, 150, 90, 220, 120, 600] };

/** Varaq bezagi: qalin sarlavha, ustun kengliklari, «Holat» uchun tanlash ro'yxati. */
function formatTab(t, sheetId) {
  const out = [{ repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: 0.9, green: 0.95, blue: 1 }, wrapStrategy: "WRAP" } }, fields: "userEnteredFormat(textFormat,backgroundColor,wrapStrategy)" } }];
  (WIDTHS[t.slug] || COL_WIDTHS).forEach((px, c) => out.push({ updateDimensionProperties: { range: { sheetId, dimension: "COLUMNS", startIndex: c, endIndex: c + 1 }, properties: { pixelSize: px }, fields: "pixelSize" } }));
  const col = (t.rows[0] || []).indexOf("Holat");
  if (col >= 0) {
    out.push({ setDataValidation: { range: { sheetId, startRowIndex: 1, startColumnIndex: col, endColumnIndex: col + 1 },
      rule: { condition: { type: "ONE_OF_LIST", values: Object.values(STATUSES).map((v) => ({ userEnteredValue: v })) }, showCustomUi: true, strict: false } } });
  }
  return out;
}

/** Jadvalda yo'q varaqlarni qo'shadi (yangi varaq turlari keyin qo'shilganda). */
async function ensureTabs(app, id, tabs) {
  const meta = await api(app, "GET", `${SHEETS}/${id}?fields=sheets.properties(sheetId,title)`);
  const have = new Set((meta.sheets || []).map((x) => x.properties.title));
  const missing = tabs.filter((t) => !have.has(t.title));
  const requests = [];
  // bezak yangilangan bo'lsa (masalan, «Holat» tanlash ro'yxati) — mavjud varaqlarga ham bir marta qo'llanadi
  if (app.db.get("sheet_fmt") !== FMT_V) {
    const ids = new Map((meta.sheets || []).map((x) => [x.properties.title, x.properties.sheetId]));
    for (const t of tabs) if (ids.has(t.title)) requests.push(...formatTab(t, ids.get(t.title)));
  }
  if (!missing.length && !requests.length) return 0;
  let next = Math.max(0, ...(meta.sheets || []).map((x) => x.properties.sheetId)) + 1;
  for (const t of missing) {
    const sheetId = next++;
    requests.push({ addSheet: { properties: { sheetId, title: t.title, index: tabs.indexOf(t), gridProperties: { frozenRowCount: 1 } } } }, ...formatTab(t, sheetId));
  }
  await api(app, "POST", `${SHEETS}/${id}:batchUpdate`, { requests });
  await app.db.set("sheet_fmt", FMT_V);
  return missing.length;
}

const q = (title) => `'${title.replace(/'/g, "''")}'`;

/** Jadvalda xodim o'zgartirgan «Holat» qiymatlarini bazaga o'qib oladi (yozishdan oldin, aks holda yo'qolardi). */
export async function pullStatuses(app, id, tabs) {
  const regionTabs = tabs.filter((t) => t.slug !== "umumiy");
  if (!regionTabs.length) return 0;
  const p = new URLSearchParams();
  for (const t of regionTabs) p.append("ranges", `${q(t.title)}!A1:Z`);
  const d = await api(app, "GET", `${SHEETS}/${id}/values:batchGet?${p}`);
  const byLabel = new Map(Object.entries(STATUSES).map(([code, label]) => [label.toLowerCase(), code]));
  for (const code of Object.keys(STATUSES)) byLabel.set(code, code);
  const lastSync = Number(app.db.get("sheet_synced") || 0);
  const seen = new Map();
  for (const vr of d.valueRanges || []) {
    const rows = vr.values || [];
    if (!rows.length) continue;
    const head = rows[0].map((h) => String(h).trim());
    const hi = head.indexOf("Havola"), si = head.indexOf("Holat");
    if (hi < 0 || si < 0) continue;
    for (const r of rows.slice(1)) {
      const m = /t\.me\/(\w+)/i.exec(String(r[hi] || ""));
      const code = byLabel.get(String(r[si] || "").trim().toLowerCase());
      if (m && code) seen.set(m[1], code);
    }
  }
  // faqat jadvaldagi kanallar asosiy kalit bo'yicha o'qiladi (butun jadval emas)
  const names = [...seen.keys()];
  const cur = new Map();
  for (let i = 0; i < names.length; i += 90) {
    const part = names.slice(i, i + 90);
    for (const r of await app.db.all(`SELECT username, status, status_at FROM channels WHERE username IN (${part.map(() => "?").join(",")})`, ...part)) cur.set(r.username, r);
  }
  const stmts = [];
  for (const [name, code] of seen) {
    const c = cur.get(name);
    // botda keyinroq o'zgartirilgan bo'lsa — bot ustun
    if (!c || c.status === code || (c.status_at || 0) > lastSync) continue;
    stmts.push(["UPDATE channels SET status=?, status_at=? WHERE username=?", code, now(), c.username]);
  }
  await app.db.batch(stmts);
  return stmts.length;
}

async function writeTabs(app, id, tabs) {
  await api(app, "POST", `${SHEETS}/${id}/values:batchClear`, { ranges: tabs.map((t) => q(t.title)) });
  await api(app, "POST", `${SHEETS}/${id}/values:batchUpdate`, {
    valueInputOption: "USER_ENTERED",
    data: tabs.map((t) => ({ range: `${q(t.title)}!A1`, values: t.rows.map((r) => (r.length ? r : [""])) })),
  });
  await app.db.set("sheet_synced", now());
}

/** Jadvalni yangilaydi (yo'q bo'lsa — yaratadi). */
export async function syncSheet(app) {
  const id = app.db.get("sheet_id");
  try {
    if (!id) return { created: await createSheet(app) };
    const before = await allTabs(app.db);
    await ensureTabs(app, id, before);
    const pulled = await pullStatuses(app, id, before);
    await writeTabs(app, id, await allTabs(app.db));
    await app.db.set("g_error", null);
    return { synced: true, pulled };
  } catch (e) {
    if (e instanceof GError && e.missing && id) {
      await app.db.set("sheet_id", null);
      return { created: await createSheet(app) };
    }
    await app.db.set("g_error", { at: now(), message: e.message });
    if (e instanceof GError && e.revoked) {
      await app.db.set("g_refresh", null);
      await app.notify(`⚠️ Google uzildi: ${e.message}\nBotda «📄 Jadval» bo'limidan qayta ulang.`);
    }
    throw e;
  }
}

/** Har qadamda chaqiriladi: oxirgi yangilanishdan sheet_sync_min daqiqa o'tgan bo'lsa yangilaydi. */
export async function sheetStep(app) {
  if (!app.db.get("g_refresh")) return { skipped: "Google ulanmagan" };
  const every = (Number(app.db.get("sheet_sync_min")) || 60) * 60;
  const last = Number(app.db.get("sheet_synced") || 0);
  const errAt = app.db.get("g_error")?.at || 0;
  // sheet_try: urinish (hatto ish yarim yo'lda uzilsa ham) 30 daqiqadan tez takrorlanmaydi
  const tried = Number(app.db.get("sheet_try") || 0);
  if (now() - last < every || now() - errAt < 600 || now() - tried < Math.min(every, 1800)) return { skipped: "vaqti emas" };
  await app.db.set("sheet_try", now());
  return syncSheet(app);
}

const page = (title, text) => new Response(
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>`
  + `<body style="font-family:system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 20px;text-align:center"><h2>${title}</h2><p>${text}</p></body>`,
  { headers: { "content-type": "text/html; charset=utf-8" } });

/** Google ruxsatdan so'ng shu manzilga qaytaradi: /oauth/google?code=…&state=… */
export async function oauthCallback(app, url, waitUntil) {
  const st = app.db.get("g_state");
  if (url.searchParams.get("error")) return page("❌ Ulanmadi", "Google ruxsat bermadi. Botga qaytib, qaytadan urinib ko'ring.");
  if (!st || st.state !== url.searchParams.get("state") || st.exp < now()) return page("❌ Havola eskirgan", "Botda «🔗 Google'ni ulash» ni qaytadan bosing.");
  await app.db.set("g_state", null);
  try {
    await exchangeCode(app, url.searchParams.get("code") || "");
  } catch (e) {
    await app.notify(`❌ Google ulanmadi: ${e.message}`);
    return page("❌ Ulanmadi", String(e.message).replace(/[<>&]/g, ""));
  }
  waitUntil((async () => {
    try {
      const r = await syncSheet(app);
      await app.notify(`✅ Google ulandi.\nJadval: ${app.db.get("sheet_url")}${r.created ? "\nJadval yaratildi va har soatda o'zi yangilanadi." : ""}`);
    } catch (e) { await app.notify(`⚠️ Google ulandi, lekin jadval yozilmadi: ${e.message}`); }
  })());
  return page("✅ Google ulandi", "Jadval yaratilmoqda. Botga qayting — havola bir necha soniyada keladi.");
}
