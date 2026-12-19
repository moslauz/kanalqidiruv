// Kuzatuvchi: bot o'zi ishlab turganini tekshiradi; muammo bo'lsa egasiga yozadi, tuzalganda — xabar beradi.
import { esc, fmtDate, now } from "./util.js";

const H = 3600;

/** Muammo haqida xabar (bir xil muammo — `every` soniyada bir marta). Tuzalganda alertOk «tiklandi» deydi. */
export async function alert(app, key, text, every = 6 * H) {
  const all = app.db.get("alerts") || {};
  const a = all[key];
  if (a && now() - a.at < every) return false;
  all[key] = { at: now(), title: text.split("\n")[0].slice(0, 120) };
  await app.db.set("alerts", all);
  await app.notify(`🚨 ${text}`);
  return true;
}

export async function alertOk(app, key, text) {
  const all = app.db.get("alerts") || {};
  if (!all[key]) return false;
  delete all[key];
  await app.db.set("alerts", all);
  await app.notify(`✅ ${text}`);
  return true;
}

/** Qadam natijasidan «oxirgi muvaffaqiyat» vaqtlarini yozadi (5 daqiqada bir — bazaga ortiqcha yozmaslik uchun). */
export async function markProgress(app, res) {
  const { db } = app;
  const ok = db.get("ok_at") || {};
  const t = now();
  let dirty = false;
  const mark = (k, cond) => { if (cond && t - (ok[k] || 0) >= 300) { ok[k] = t; dirty = true; } };
  mark("measure", res.measure?.measured > 0);
  mark("refs", res.refs?.checked > 0);
  mark("discover", res.discover && !res.discover.error && !res.discover.skipped);
  // ketma-ket xatolar
  const errs = db.get("step_errs") || {};
  const seen = new Set();
  for (const e of res.errors || []) {
    const label = e.split(":")[0];
    seen.add(label);
    errs[label] = { n: (errs[label]?.n || 0) + 1, msg: e.slice(0, 300), since: errs[label]?.since || t };
    dirty = true;
  }
  for (const k of Object.keys(errs)) if (!seen.has(k)) { delete errs[k]; dirty = true; }
  if (dirty) { await db.set("ok_at", ok); await db.set("step_errs", errs); }
}

/** 10 daqiqada bir: navbatlar yurayaptimi, profil va Google sog'mi. */
export async function watchStep(app) {
  const { db } = app;
  const t = now();
  if (t - Number(db.get("watch_at") || 0) < 600) return { skipped: true };
  await db.set("watch_at", t);
  if (db.get("paused")) return { paused: true };
  if (!db.get("ok_at")) { await db.set("ok_at", { measure: t, refs: t, discover: t }); return { baseline: true }; }
  const ok = { ...db.get("ok_at") };
  const last = db.get("mt_last");
  if (last?.at && !last.error && last.op !== "-") ok.discover = Math.max(ok.discover || 0, last.at);
  const out = [];
  const since = (k) => (ok[k] ? `${fmtDate(ok[k], true)} dan beri` : "uzoq vaqtdan beri");
  const tmeSkip = Number(db.get("tme_skip_until") || 0);
  const tmeNote = tmeSkip > t ? `\nSabab: t.me cheklov qo'ydi, ${fmtDate(tmeSkip, true)} gacha kutilyapti.` : "";

  // 1) kanallarni o'lchash
  const overdue = (await db.one("SELECT COUNT(*) AS n FROM channels WHERE next_check<=?", t - H))?.n || 0;
  if (overdue >= 20 && t - (ok.measure || 0) > H) {
    out.push("measure");
    await alert(app, "measure", `<b>Kanallarni o'lchash to'xtab qoldi</b> (${since("measure")}).\nNavbatda ${overdue} ta kanal kutyapti.${tmeNote}`);
  } else await alertOk(app, "measure", "Kanallarni o'lchash yana ishlayapti.");

  // 2) postlarda tilga olingan kanallarni tekshirish navbati
  const pending = (await db.one("SELECT COUNT(*) AS n FROM refs WHERE kind='pending'"))?.n || 0;
  if (pending >= 50 && t - (ok.refs || 0) > 2 * H) {
    out.push("refs");
    const api = Number(db.get("refs_api_skip_until") || 0);
    await alert(app, "refs", `<b>Kanal nomlarini tekshirish navbati yurmayapti</b> (${since("refs")}), navbatda ${pending} ta.`
      + (api > t ? `\nTelegram bot so'rovlari ${fmtDate(api, true)} gacha cheklangan — t.me orqali tekshirilyapti.` : "") + tmeNote);
  } else await alertOk(app, "refs", "Kanal nomlarini tekshirish navbati yana yurayapti.");

  // 3) t.me uzoq cheklov
  if (tmeSkip - t > H) { out.push("tme"); await alert(app, "tme", `<b>t.me uzoq muddatga cheklov qo'ydi</b> — ${fmtDate(tmeSkip, true)} gacha.`); }
  else await alertOk(app, "tme", "t.me cheklovi tugadi.");

  // 4) Telegram profil (qidiruv)
  const mtErr = db.get("mt_error");
  const mtSkip = Number(db.get("mt_skip_until") || 0);
  if (!db.get("mt_session")) {
    out.push("mt");
    await alert(app, "mt", "<b>Qidiruv uchun Telegram profil ulanmagan</b> — yangi kanal va kino botlar topilmayapti.\nBotda «🔑 Profil» bo'limidan ulang.", 24 * H);
  } else if (mtSkip - t > 3 * H) {
    out.push("mt");
    await alert(app, "mt", `<b>Telegram qidiruvni cheklab qo'ydi</b> (FLOOD) — ${fmtDate(mtSkip, true)} gacha kutilyapti.`
      + (mtErr?.message ? `\nXato: ${esc(mtErr.message)}` : "") + "\nBot o'zi kutadi; ko'p takrorlansa, «so'rovlar orasidagi vaqt»ni oshiraman.", 12 * H);
  } else if (t - (ok.discover || 0) > 6 * H && mtSkip <= t) {
    out.push("mt");
    await alert(app, "mt", `<b>Telegram qidiruvi natija bermayapti</b> (${since("discover")}).` + (mtErr?.message ? `\nOxirgi xato: ${esc(mtErr.message)}` : ""), 12 * H);
  } else await alertOk(app, "mt", "Telegram qidiruvi yana ishlayapti.");

  // 5) Google jadvallar
  for (const [key, name, errKey] of [["g", "Asosiy jadval", "g_error"], ["svc", "Xizmatlar jadvali", "svc_error"]]) {
    const e = db.get(errKey);
    const syncedKey = key === "g" ? "sheet_synced" : "svc_sheet_synced";
    const synced = Number(db.get(syncedKey) || 0);
    if (db.get("g_refresh") && e?.message && e.at > synced && t - synced > 3 * H) {
      out.push(key);
      await alert(app, "sheet_" + key, `<b>${name} yangilanmayapti</b> (oxirgi yangilanish: ${fmtDate(synced, true) || "—"}).\nXato: ${esc(e.message)}`);
    } else await alertOk(app, "sheet_" + key, `${name} yana yangilanyapti.`);
  }

  // 6) ichki qadam ketma-ket xato bersa (10 daqiqadan ko'p)
  const errs = db.get("step_errs") || {};
  for (const [label, e] of Object.entries(errs)) {
    if (e.n >= 20) { out.push("err:" + label); await alert(app, "err:" + label, `<b>Ichki xato takrorlanyapti</b> (${fmtDate(e.since, true)} dan beri): ${esc(e.msg)}`); }
  }
  const alerts = db.get("alerts") || {};
  for (const k of Object.keys(alerts)) if (k.startsWith("err:") && !errs[k.slice(4)]) await alertOk(app, k, `Ichki xato tuzaldi: ${esc(k.slice(4))}.`);
  return { problems: out };
}
