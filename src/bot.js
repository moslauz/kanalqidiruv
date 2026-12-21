// Boshqaruv boti: holat, jadval, Telegram profilni ulash, kanal qo'shish, kanal kartasi, kalit so'zlar.
import { ensureSetup } from "./app.js";
import { DEFAULT_OFFER, STATUSES } from "./export.js";
import { authUrl, redirectUri, syncSheet } from "./gsheets.js";
import { randomCode } from "./app.js";
import { MTError } from "./mt.js";
import { fmtMoney, parseOffer, saveOffers, SVC_STATUSES } from "./offers.js";
import { REGIONS, TABS, rname } from "./regions.js";
import { adminGroups, cleanUser, createOrder, DEFAULT_SVC_MSG, ORDER_DAYS, orderResult, resultLine, svcMessage, verdict } from "./orders.js";
import { latestOffers, syncSvcSheet } from "./svcsheet.js";
import { competitorReport, priceRanking } from "./insights.js";
import { kb } from "./tg.js";
import { DAY, esc, fmtDate, fmtNum, now } from "./util.js";

const SECRET_NOTE = "Xabaringiz darhol o'chiriladi va hech kimga ko'rinmaydi.";

function mainKb(db) {
  return kb([
    [["📊 Holat", "h"], ["📄 Jadval", "sh"]],
    [["🔑 Profil", "pf"], ["🔤 Kalit so'zlar", "kw"]],
    [["➕ Kanal qo'shish", "add"], ["🔎 Kanal kartasi", "card"]],
    [["💰 Odam qo'shish narxlari", "sv"], ["🏆 Narx reytingi", "svr"]],
    [["📈 Raqib kanallar", "cmp"]],
    [[db.get("paused") ? "▶️ Davom ettirish" : "⏸ To'xtatish", "pause"]],
  ]);
}
const backKb = (to = "m") => kb([[["⬅️ Orqaga", to]]]);

class Ctx {
  constructor(app, update) {
    this.app = app; this.db = app.db; this.bot = app.bot; this.update = update;
    this.msg = update.message || update.callback_query?.message;
    this.chatId = this.msg?.chat?.id;
    this.fromId = (update.message || update.callback_query)?.from?.id;
    this.cb = update.callback_query || null;
  }
  async show(text, markup) {
    if (this.cb) {
      try {
        return await this.bot.call("editMessageText", { chat_id: this.chatId, message_id: this.msg.message_id, text, parse_mode: "HTML", reply_markup: markup, link_preview_options: { is_disabled: true } });
      } catch (e) { if (/not modified/i.test(e.message)) return; }
    }
    return this.bot.send(this.chatId, text, { reply_markup: markup });
  }
  reply(text, markup) { return this.bot.send(this.chatId, text, markup ? { reply_markup: markup } : {}); }
  async answer(text = "") { if (this.cb) { try { await this.bot.call("answerCallbackQuery", { callback_query_id: this.cb.id, text }); } catch { /* */ } } }
  async deleteIncoming() { try { await this.bot.call("deleteMessage", { chat_id: this.chatId, message_id: this.update.message.message_id }); } catch { /* */ } }
  ask(action, text, extra = {}) { return this.db.setState(this.chatId, { action, ...extra }).then(() => this.reply(text + "\n\n<i>Bekor qilish: /cancel</i>")); }
}

export async function handleUpdate(app, update) {
  const ctx = new Ctx(app, update);
  if (!ctx.chatId || ctx.msg?.chat?.type !== "private") return;
  await ensureSetup(app);
  const admin = app.db.get("admin_id");
  const text = update.message?.text || "";
  if (!admin) {
    const code = /^\/start\s+(\S+)/.exec(text)?.[1];
    if (code && app.db.get("claim_code") && code === app.db.get("claim_code")) {
      await app.db.set("admin_id", ctx.fromId);
      await app.db.set("claim_code", null);
      return ctx.reply("✅ Siz bot egasisiz. Endi bot faqat sizga bo'ysunadi.", mainKb(app.db));
    }
    return ctx.reply("Bu bot shaxsiy.");
  }
  if (String(ctx.fromId) !== String(admin)) return ctx.cb ? ctx.answer("Ruxsat yo'q") : null;

  if (ctx.cb) {
    await ctx.answer();
    return onCallback(ctx, ctx.cb.data || "");
  }
  if (text === "/cancel") { await app.db.setState(ctx.chatId, null); return ctx.reply("Bekor qilindi.", mainKb(app.db)); }
  if (text.startsWith("/start") || text === "/menu") { await app.db.setState(ctx.chatId, null); return menu(ctx); }
  const st = await app.db.state(ctx.chatId);
  if (st && INPUTS[st.action]) return INPUTS[st.action](ctx, st, update.message);
  // holatsiz: kanal havolasi yoki uzatilgan post — kanal qo'shish deb qabul qilamiz
  return addChannels(ctx, update.message);
}

function menu(ctx) {
  return ctx.show("🔍 <b>Kanal qidiruv</b>\nO'zbekiston bo'yicha ish/vakansiya kanallarini topadi, faolligini o'lchaydi va Google Sheets'ga yozadi.", mainKb(ctx.db));
}

// ---------------------------------------------------------------- tugmalar
async function onCallback(ctx, data) {
  const [key, ...args] = data.split(":");
  switch (key) {
    case "m": await ctx.db.setState(ctx.chatId, null); return menu(ctx);
    case "h": return statusView(ctx);
    case "sh": return sheetView(ctx);
    case "pf": return profileView(ctx);
    case "pfc": return ctx.ask("mt_api_id", "🔑 <b>1/4.</b> Zaxira profil uchun <b>api id</b> ni yuboring (faqat raqamlar).\nUni my.telegram.org → API development tools sahifasidan olasiz.\n" + SECRET_NOTE);
    case "pfx": return ctx.show("Profil uzilsinmi? Qidiruv to'xtaydi.", kb([[["✅ Ha, uzish", "pfxy"], ["❌ Yo'q", "pf"]]]));
    case "pfxy": await ctx.app.mt.logout(); return profileView(ctx, "🔌 Profil uzildi.");
    case "kw": return keywordsView(ctx);
    case "kwa": return ctx.ask("kw_add", "🔤 Qidiriladigan so'zlarni yuboring — har birini yangi qatorda. Ular navbatda birinchi turadi.");
    case "add": return ctx.ask("ch_add", "➕ Kanal havolalari yoki @username'larini yuboring (bir xabarda bir nechta bo'lishi mumkin) yoki kanaldan postni uzating.");
    case "card": return ctx.ask("card", "🔎 Kanal @username'ini yoki havolasini yuboring.");
    case "st": {
      const [u, code] = args;
      if (STATUSES[code]) await ctx.db.run("UPDATE channels SET status=?, status_at=? WHERE username=?", code, now(), u);
      return cardView(ctx, u);
    }
    case "rgp": return ctx.show(`📍 @${esc(args[0])} qaysi viloyatga tegishli?`, kb([...grid(TABS, (r) => [r.name, `rg:${args[0]}:${r.slug}`]), [["🤖 Avtomatik aniqlansin", `rg:${args[0]}:auto`]], [["⬅️ Orqaga", `cd:${args[0]}`]]]));
    case "rg": {
      const [u, slug] = args;
      if (slug === "auto") await ctx.db.run("UPDATE channels SET region_manual=0, next_check=0 WHERE username=?", u);
      else await ctx.db.run("UPDATE channels SET region=?, region_manual=1 WHERE username=?", slug, u);
      return cardView(ctx, u, slug === "auto" ? "Viloyat keyingi o'lchashda aniqlanadi." : "✅ Viloyat saqlandi.");
    }
    case "re": await ctx.db.run("UPDATE channels SET next_check=0 WHERE username=?", args[0]); return cardView(ctx, args[0], "🔄 1–2 daqiqada qayta o'lchanadi.");
    case "cd": return cardView(ctx, args[0]);
    case "gcl": return ctx.ask("g_client_id", "🔑 <b>Client ID</b> ni yuboring (…apps.googleusercontent.com bilan tugaydi).\n" + SECRET_NOTE);
    case "gconn": {
      if (!ctx.db.get("g_client_id")) return sheetView(ctx);
      const state = randomCode(24);
      await ctx.db.set("g_state", { state, exp: now() + 1800 });
      return ctx.show("🔗 Tugmani bosing, jadval yaratiladigan Google hisobini tanlang va ruxsat bering.\n\n"
        + "Agar «Google hasn't verified this app» chiqsa: <b>Advanced</b> → <b>Go to Kanal qidiruv</b> → Continue. Bu sizning o'z ilovangiz, xavfsiz.\n\nHavola 30 daqiqa amal qiladi.",
        kb([[["🔗 Google bilan kirish", await authUrl(ctx.app, state)]], [["⬅️ Orqaga", "sh"]]]));
    }
    case "gsync": {
      try {
        const r = await syncSheet(ctx.app);
        return sheetView(ctx, r.created ? "✅ Jadval yaratildi." : "✅ Jadval yangilandi.");
      } catch (e) { return sheetView(ctx, `❌ ${esc(e.message)}`); }
    }
    case "gdis": return ctx.show("Google uzilsinmi? Jadval o'chmaydi, lekin yangilanmay qoladi.", kb([[["✅ Ha, uzish", "gdisy"], ["❌ Yo'q", "sh"]]]));
    case "gdisy":
      for (const k of ["g_refresh", "g_access", "g_error"]) await ctx.db.set(k, null);
      return sheetView(ctx, "🔌 Google uzildi.");
    case "offer": return ctx.show(["✏️ <b>Taklif matni</b> — «Shartnoma» varag'ida har kanal uchun tayyor xabar.",
      "O'rniga qo'yiladi: <code>{kanal}</code>, <code>{kunlik}</code> (kuniga postlar), <code>{viloyat}</code>.", "",
      "Hozirgi matn:", `<i>${esc(ctx.db.get("offer_text") || DEFAULT_OFFER)}</i>`].join("\n"),
      kb([[["✏️ O'zgartirish", "offere"]], ...(ctx.db.get("offer_text") ? [[["♻️ Standart matnga qaytarish", "offerd"]]] : []), [["⬅️ Orqaga", "sh"]]]));
    case "offere": return ctx.ask("offer_text", "✏️ Yangi taklif matnini yuboring. <code>{kanal}</code>, <code>{kunlik}</code>, <code>{viloyat}</code> o'rniga kanal ma'lumotlari qo'yiladi.");
    case "offerd": await ctx.db.set("offer_text", null); return sheetView(ctx, "♻️ Standart taklif matni tiklandi. Jadvalda keyingi yangilanishda chiqadi.");
    case "pause": await ctx.db.set("paused", !ctx.db.get("paused")); return menu(ctx);
    case "sv": return svcView(ctx);
    case "svr": {
      const r = await priceRanking(ctx.db);
      return ctx.show(r.text, kb([[["💰 Barcha narxlar", "sv"], ["🧪 Sinov buyurtmalar", "ol"]], [["⬅️ Orqaga", "m"]]]));
    }
    case "cmp": {
      const t = await competitorReport(ctx.db);
      return ctx.show(t || "📈 Hali yetarli ma'lumot yo'q — ish kanallari o'lchanib bo'lgach (bir necha kun) hisobot chiqadi.",
        kb([[[`📬 Dushanba hisoboti: ${ctx.db.get("comp_report") === false ? "❌" : "✅"}`, "cmpt"]], [["⬅️ Orqaga", "m"]]]));
    }
    case "cmpt": await ctx.db.set("comp_report", ctx.db.get("comp_report") === false); return onCallback(ctx, "cmp");
    case "svs": {
      if (!ctx.db.get("g_refresh")) return svcView(ctx, "Avval «📄 Jadval» bo'limida Google'ni ulang.");
      try {
        const r = await syncSvcSheet(ctx.app);
        return svcView(ctx, r.created ? "✅ Xizmatlar jadvali yaratildi." : "✅ Jadval yangilandi.");
      } catch (e) { return svcView(ctx, `❌ ${esc(e.message)}`); }
    }
    case "ss": {
      const [u, code] = args;
      if (SVC_STATUSES[code]) await ctx.db.run("UPDATE channels SET svc_status=?, svc_status_at=? WHERE username=?", code, now(), u);
      return cardView(ctx, u);
    }
    // ---- sinov buyurtma
    case "ob": return orderStart(ctx, args[0]);
    case "ob2": {
      const own = await ownList(ctx.db);
      const target = own[Number(args[1])]?.username;
      if (!target) return orderStart(ctx, args[0]);
      return ctx.ask("ord_qty", `🧪 @${esc(args[0])} → @${esc(target)}\n\n<b>Nechta odam</b> buyurtma qildingiz? Faqat sonini yozing, masalan <code>1000</code>.`, { svc: args[0], target });
    }
    case "obo": return ctx.ask("ord_target", "🧪 Odam qo'shiladigan kanalingiz @username'ini yoki havolasini yuboring.", { svc: args[0] });
    case "ol": return ordersView(ctx);
    case "ox": return ctx.show(`Sinov buyurtma #${esc(args[0])} o'chirilsinmi? (Xizmat kanali o'chmaydi, faqat shu buyurtma yozuvi.)`, kb([[["✅ Ha, o'chirish", `oxy:${args[0]}`], ["❌ Yo'q", "ol"]]]));
    case "oxy": await ctx.db.run("DELETE FROM orders WHERE id=?", Number(args[0])); return ordersView(ctx, "🗑 Buyurtma yozuvi o'chirildi.");
    // ---- adminga xabar
    case "am": return adminMsgView(ctx, args[0]);
    case "smt": return ctx.show(["✉️ <b>Adminga xabar matni</b> — xizmat kartasida va jadvalning «Adminga xabar» ustunida chiqadi.",
      "<code>{kanal}</code> o'rniga xizmat kanali, <code>{narx}</code> o'rniga e'londagi narx qo'yiladi.", "", `<pre>${esc(ctx.db.get("svc_msg_text") || DEFAULT_SVC_MSG)}</pre>`].join("\n"),
      kb([[["✏️ O'zgartirish", "sme"], ["♻️ Standart", "smd"]], [["⬅️ Orqaga", "sv"]]]));
    case "sme": return ctx.ask("svc_msg", "✏️ Yangi xabar matnini yuboring. <code>{kanal}</code> va <code>{narx}</code> ishlatishingiz mumkin.");
    case "smd": await ctx.db.set("svc_msg_text", null); return svcView(ctx, "♻️ Standart xabar matni tiklandi.");
    default: return menu(ctx);
  }
}

const ownList = (db) => db.all("SELECT username, title, subs FROM own ORDER BY username LIMIT 20");

async function orderStart(ctx, svc) {
  const own = await ownList(ctx.db);
  const rows = own.map((o, i) => [[`📢 ${o.title || "@" + o.username}${o.subs != null ? ` (${o.subs})` : ""}`, `ob2:${svc}:${i}`]]);
  rows.push([["✍️ Boshqa kanal", `obo:${svc}`]], [["⬅️ Orqaga", `cd:${svc}`]]);
  return ctx.show([`🧪 <b>Sinov buyurtma</b> — @${esc(svc)}`, "",
    "Xizmatga kichik buyurtma bering (masalan 1000 ta) va shu yerga yozing. Bot kanalingiz obunachilarini " + ORDER_DAYS + " kun kuzatadi va aytadi:",
    "• nechta odam keldi, nechtasi qoldi;", "• 1000 ta QOLGAN odam aslida necha pulga tushdi;", "• xizmat holati o'zi «Sinaldi — yaxshi/yomon» bo'ladi.", "",
    "Yaxshisi: buyurtma boshlanishidan oldin yozing (hozirgi obunachilar soni boshlang'ich deb olinadi).", "",
    "Qaysi kanalingizga odam qo'shiladi?"].join("\n"), kb(rows));
}

async function ordersView(ctx, note = "") {
  const rows = await ctx.db.all("SELECT * FROM orders ORDER BY done_at IS NOT NULL, at DESC LIMIT 15");
  const lines = ["🧪 <b>Sinov buyurtmalar</b>", ""];
  const btn = [];
  if (!rows.length) lines.push("<i>Hali yo'q. Xizmat kartasida «🧪 Sinov buyurtma» tugmasini bosing.</i>");
  for (const o of rows) {
    const head = `#${o.id} @${esc(o.svc)} → @${esc(o.target)} · ${o.qty} ta · ${fmtMoney(o.paid)} · ${fmtDate(o.at)}`;
    if (o.done_at) lines.push(`✅ ${head}`, `   ${esc(resultLine(o))} — <b>${esc(verdict(o).text)}</b>`);
    else {
      const r = orderResult(o);
      lines.push(`⏳ ${head}`, `   ${Math.floor((now() - o.at) / DAY)}/${ORDER_DAYS} kun · boshida ${o.base ?? "—"}, hozir ${o.cur ?? "—"}${r ? ` (keldi ${r.arrived})` : ""}`);
    }
    btn.push([`❌ #${o.id}`, `ox:${o.id}`]);
  }
  if (note) lines.push("", note);
  return ctx.show(lines.join("\n"), kb([...grid(btn, (x) => x, 4), [["⬅️ Orqaga", "sv"]]]));
}

async function adminMsgView(ctx, u) {
  const o = (await latestOffers(ctx.db, "subs")).find((x) => x.username === u) || { username: u };
  const contacts = String([o.contacts, o.admin].filter(Boolean).join(",")).split(/[,\s]+/).map((x) => x.replace(/^@/, ""))
    .filter((x, i, a) => /^[A-Za-z]\w{3,31}$/.test(x) && !/bot$/i.test(x) && a.indexOf(x) === i).slice(0, 3);
  const rows = contacts.map((c) => [[`💬 @${c} ga yozish`, `https://t.me/${c}`]]);
  rows.push([["✏️ Matnni o'zgartirish", "smt"]], [["⬅️ Orqaga", `cd:${u}`]]);
  return ctx.show(["✉️ <b>Adminga xabar</b> — matnni bosib nusxa oling va adminga yuboring:", "", `<pre>${esc(svcMessage(ctx.db, o))}</pre>`].join("\n"), kb(rows));
}

function grid(items, fn, cols = 2) {
  const rows = [];
  for (let i = 0; i < items.length; i += cols) rows.push(items.slice(i, i + cols).map(fn));
  return rows;
}

// ---------------------------------------------------------------- ekranlar
/** «120 000», «120k», «120 ming», «1,5 mln» → son. */
export function parseAmount(text) {
  const s = String(text || "").toLowerCase().replace(/so'?m|сум|uzs/g, "").trim();
  const m = /^([\d\s.,]+)\s*(k|ming|минг|тыс\S*|mln|million|млн)?$/.exec(s);
  if (!m) return null;
  let num = m[1].replace(/\s/g, "");
  if (m[2] && /^\d+[.,]\d{1,2}$/.test(num)) num = num.replace(",", ".");
  else num = num.replace(/[.,]/g, "");
  const n = Number(num);
  if (!Number.isFinite(n)) return null;
  const mul = !m[2] ? 1 : /^(k|ming|минг|тыс)/.test(m[2]) ? 1e3 : 1e6;
  return Math.round(n * mul);
}

async function statusView(ctx) {
  const { db } = ctx;
  const t = now();
  const tot = await db.one(`SELECT COUNT(*) AS n, SUM(CASE WHEN checked_at IS NOT NULL THEN 1 ELSE 0 END) AS checked,
    SUM(CASE WHEN is_job=1 AND closed=0 THEN 1 ELSE 0 END) AS jobs, SUM(CASE WHEN next_check<=? THEN 1 ELSE 0 END) AS due,
    SUM(CASE WHEN found_at>=? THEN 1 ELSE 0 END) AS today FROM channels`, t, t - DAY);
  const per = await db.all("SELECT region, COUNT(*) AS n FROM channels WHERE is_job=1 AND closed=0 GROUP BY region ORDER BY n DESC");
  const kw = await db.one("SELECT COUNT(*) AS n, SUM(CASE WHEN last_run>0 THEN 1 ELSE 0 END) AS done FROM keywords");
  const kino = await db.one(`SELECT (SELECT COUNT(*) FROM channels WHERE is_kino=1) AS ch, (SELECT COUNT(*) FROM channels WHERE is_svc=1) AS svc,
    (SELECT COUNT(*) FROM bots) AS bots, (SELECT COUNT(*) FROM bots WHERE checked_at IS NOT NULL) AS bdone,
    (SELECT COUNT(*) FROM channels WHERE source='kinobot') AS fromBots, (SELECT COUNT(*) FROM refs WHERE kind='pending' AND src IS NOT NULL) AS refq,
    (SELECT COUNT(*) FROM keywords WHERE kind='kino') AS kn, (SELECT SUM(CASE WHEN last_run>0 THEN 1 ELSE 0 END) FROM keywords WHERE kind='kino') AS kdone,
    (SELECT COUNT(*) FROM keywords WHERE kind='xizmat') AS xn, (SELECT SUM(CASE WHEN last_run>0 THEN 1 ELSE 0 END) FROM keywords WHERE kind='xizmat') AS xdone`) || {};
  const me = db.get("mt_me");
  const last = db.get("mt_last");
  const skip = Number(db.get("mt_skip_until") || 0);
  const lines = [
    "📊 <b>Holat</b>", "",
    `Topilgan kanallar: <b>${fmtNum(tot.n || 0)}</b> (oxirgi 24 soatda +${fmtNum(tot.today || 0)})`,
    `Tekshirilgan: ${fmtNum(tot.checked || 0)} · navbatda: ${fmtNum(tot.due || 0)}`,
    `Ish/vakansiya kanallari: <b>${fmtNum(tot.jobs || 0)}</b>`, "",
    per.length ? per.map((r) => `• ${esc(rname(r.region))}: ${r.n}`).join("\n") : "<i>Hali ish kanali topilmadi.</i>", "",
    `🔤 Kalit so'zlar: ${kw.done || 0} / ${kw.n || 0} qidirildi`, "",
    "🎬 <b>Kino botlar va odam qo'shish xizmatlari</b>",
    `Kino kanallar: ${fmtNum(kino.ch || 0)} · kino botlar: ${fmtNum(kino.bots || 0)} (tavsifi o'qilgan: ${fmtNum(kino.bdone || 0)})`,
    `Bot tavsifidan kelgan kanallar: ${fmtNum(kino.fromBots || 0)} · tekshirish navbatida: ${fmtNum(kino.refq || 0)}`,
    `Narxi topilgan xizmatlar: <b>${fmtNum(kino.svc || 0)}</b>`,
    `Kino so'zlari: ${kino.kdone || 0} / ${kino.kn || 0} · xizmat so'zlari: ${kino.xdone || 0} / ${kino.xn || 0}`, "",
    `🔑 Profil: ${me ? `ulangan (${esc(me.name || "")}${me.username ? " @" + esc(me.username) : ""})` : "ulanmagan — Telegram qidiruvi ishlamayapti"}`,
  ];
  if (last?.op && last.op !== "-") {
    const name = { search: "qidiruv", recs: "o'xshash kanallar", chatlist: "papka", hashtag: "heshteg", botinfo: "bot tavsifi" }[last.op] || last.op;
    lines.push(`Oxirgi amal: ${name} «${esc(last.arg || "")}» — ${last.error ? "❌ " + esc(last.error) : `${last.found} ta kanal, ${last.added} ta yangi`} (${fmtDate(last.at, true)})`);
  }
  if (skip > t) lines.push(`⏳ Telegram cheklovi: qidiruv ${fmtDate(skip, true)} da davom etadi.`);
  const own = await db.one("SELECT COUNT(*) AS n FROM own");
  const ord = await db.one("SELECT COUNT(*) AS n, SUM(CASE WHEN done_at IS NULL THEN 1 ELSE 0 END) AS open FROM orders");
  lines.push("", `📢 O'z kanallarimiz: ${own?.n || 0} · 🧪 sinov buyurtmalar: ${ord?.n || 0} (kuzatilmoqda: ${ord?.open || 0})`);
  const alerts = Object.values(db.get("alerts") || {});
  lines.push(alerts.length ? `🚨 Ochiq muammolar: ${alerts.map((a) => esc(a.title.replace(/<[^>]+>/g, ""))).join("; ")}` : "✅ Kuzatuvchi: muammo yo'q");
  if (db.get("paused")) lines.push("⏸ Bot to'xtatilgan.");
  return ctx.show(lines.join("\n"), kb([[["🔄 Yangilash", "h"]], [["⬅️ Orqaga", "m"]]]));
}

const G_GUIDE = (app) => [
  "Google bir marta «kalit» (OAuth client) yaratishni talab qiladi. Bepul, karta kerak emas, ~5 daqiqa:",
  "1. https://console.cloud.google.com ga Google hisobingiz bilan kiring → yuqorida «Select a project» → <b>New project</b> → nomi: <code>Kanal qidiruv</code> → Create.",
  "2. https://console.cloud.google.com/apis/library/sheets.googleapis.com → <b>Enable</b> (Google Sheets API).",
  "3. https://console.cloud.google.com/auth/overview → <b>Get started</b> → App name: <code>Kanal qidiruv</code>, email — o'zingizniki → Audience: <b>External</b> → Create.",
  "4. https://console.cloud.google.com/auth/audience → <b>Publish app</b> → Confirm (aks holda ruxsat 7 kunda tugaydi).",
  "5. https://console.cloud.google.com/auth/clients → <b>Create client</b> → Application type: <b>Web application</b> → Authorized redirect URIs → <b>Add URI</b>:",
  `<code>${esc(redirectUri(app))}</code>`,
  "→ Create. Chiqqan <b>Client ID</b> va <b>Client secret</b> ni shu botga yuborasiz.",
].join("\n");

async function sheetView(ctx, note = "") {
  const { db } = ctx;
  const url = db.get("sheet_url");
  const lines = ["📄 <b>Jadval (Google Sheets)</b>", ""];
  const rows = [];
  if (db.get("g_refresh")) {
    lines.push("Google: ✅ ulangan");
    if (url) lines.push(`Jadval: ${esc(url)}`);
    const synced = db.get("sheet_synced");
    lines.push(`Oxirgi yangilanish: ${synced ? fmtDate(synced, true) : "hali yo'q"} · har ${Number(db.get("sheet_sync_min")) || 60} daqiqada o'zi yangilanadi.`);
    if (url) rows.push([["📄 Jadvalni ochish", url]]);
    rows.push([["🔄 Hozir yangilash", "gsync"], ["🔌 Google'ni uzish", "gdis"]]);
  } else {
    lines.push("Google hali ulanmagan. Ulangach, bot Google hisobingizda jadval yaratadi: har viloyat alohida varaqda, «Umumiy» — xulosa. Jadval har soatda o'zi yangilanadi.");
    if (db.get("g_client_id")) {
      lines.push("", "«🔗 Google'ni ulash» ni bosing, hisobingizni tanlang va ruxsat bering.");
      rows.push([["🔗 Google'ni ulash", "gconn"]], [["🔑 Client ID/secret'ni almashtirish", "gcl"]]);
    } else {
      lines.push("", G_GUIDE(ctx.app));
      rows.push([["🔑 Client ID va secret'ni yuborish", "gcl"]]);
    }
  }
  const err = db.get("g_error");
  if (err?.message) lines.push("", `Oxirgi xato (${fmtDate(err.at, true)}): ${esc(err.message)}`);
  if (note) lines.push("", note);
  rows.push([["✏️ Xodim uchun taklif matni", "offer"]]);
  rows.push([["⬅️ Orqaga", "m"]]);
  return ctx.show(lines.join("\n"), kb(rows));
}

const SVC_WARN = "⚠️ Narxlar xizmatlar e'lon qilganidek. Oldindan katta summa to'lamang — avval kichik buyurtma (1000 ta) bilan sinab ko'ring.";

async function svcView(ctx, note = "") {
  const { db } = ctx;
  const subs = (await latestOffers(db, "subs")).filter((o) => o.svc_status !== "firibgar" && !o.closed);
  const n = await db.one("SELECT COUNT(*) AS n FROM channels WHERE is_svc=1");
  const b = await db.one("SELECT COUNT(*) AS n, SUM(CASE WHEN checked_at IS NOT NULL THEN 1 ELSE 0 END) AS done, SUM(COALESCE(refs,0)) AS refs FROM bots");
  const aud = { yopiq: "yopiq", ochiq: "ochiq" };
  const lines = ["💰 <b>Odam qo'shish xizmatlari</b> (faqat jonli odam, asosan kino botlar orqali)", "",
    `Topilgan xizmatlar: <b>${n?.n || 0}</b> · narxlar: ${subs.length}`,
    `🎬 Kino botlar: ${b?.n || 0} ta topildi, ${b?.done || 0} tasining tavsifi o'qildi (${b?.refs || 0} ta kanal/admin havolasi)`, ""];
  if (subs.length) {
    lines.push("👥 <b>Eng arzon — 1000 ta odam:</b>");
    for (const o of subs.slice(0, 10)) {
      lines.push(`• ${fmtMoney(o.price)} — @${esc(o.username)} · ${esc(o.method || "")}${aud[o.audience] ? ` (${aud[o.audience]} kanal)` : ""}${o.warnings ? ` ⚠️ ${esc(o.warnings)}` : ""}`);
    }
    lines.push("");
  }
  if (!subs.length) lines.push("<i>Hali narx topilmadi. Bot Telegram'dan odam qo'shish xizmatlarini qidiryapti. Bilgan xizmatingiz bo'lsa — narx postini shu botga uzating yoki «➕ Kanal qo'shish» orqali @kanalini yuboring.</i>", "");
  lines.push(SVC_WARN);
  const url = db.get("svc_sheet_url");
  if (url) lines.push("", `Jadval: ${esc(url)}`);
  const err = db.get("svc_error");
  if (err?.message) lines.push(`Oxirgi xato (${fmtDate(err.at, true)}): ${esc(err.message)}`);
  if (note) lines.push("", note);
  const rows = [];
  if (url) rows.push([["📄 Jadvalni ochish", url]]);
  rows.push([[db.get("g_refresh") ? (url ? "🔄 Jadvalni yangilash" : "📄 Jadval yaratish") : "🔗 Google'ni ulash", db.get("g_refresh") ? "svs" : "sh"]]);
  rows.push([["🧪 Sinov buyurtmalar", "ol"], ["✉️ Xabar matni", "smt"]]);
  rows.push([["➕ Xizmat qo'shish", "add"], ["🔄 Yangilash", "sv"]], [["⬅️ Orqaga", "m"]]);
  return ctx.show(lines.join("\n"), kb(rows));
}

async function profileView(ctx, note = "") {
  const { db } = ctx;
  const me = db.get("mt_me");
  const err = db.get("mt_error");
  const lines = ["🔑 <b>Telegram profil</b> (kanallarni qidirish uchun)", ""];
  if (me && db.get("mt_session")) {
    lines.push(`Ulangan: <b>${esc(me.name || "")}</b>${me.username ? " @" + esc(me.username) : ""}`, `Raqam: ${esc(String(db.get("mt_phone") || "").replace(/\d(?=\d{4})/g, "•"))}`);
  } else {
    lines.push("Profil ulanmagan.", "", "Kerak bo'ladi: zaxira raqamli Telegram profil, uning api id va api hash'i (my.telegram.org), kirish kodi.",
      "Asosiy profilingizni ishlatmang: Telegram tez-tez qidiruv uchun profilni vaqtincha cheklashi mumkin.");
  }
  if (err?.message) lines.push("", `Oxirgi xato (${fmtDate(err.at, true)}): ${esc(err.message)}`);
  if (note) lines.push("", note);
  const rows = me && db.get("mt_session") ? [[["🔌 Profilni uzish", "pfx"]]] : [[["🔑 Profilni ulash", "pfc"]]];
  rows.push([["⬅️ Orqaga", "m"]]);
  return ctx.show(lines.join("\n"), kb(rows));
}

async function keywordsView(ctx) {
  const { db } = ctx;
  const kw = await db.one("SELECT COUNT(*) AS n, SUM(CASE WHEN last_run>0 THEN 1 ELSE 0 END) AS done, SUM(custom) AS custom FROM keywords");
  const top = await db.all("SELECT q, found FROM keywords WHERE found>0 ORDER BY found DESC LIMIT 8");
  const recent = await db.all("SELECT q, found, last_run FROM keywords WHERE last_run>0 ORDER BY last_run DESC LIMIT 5");
  const lines = [
    "🔤 <b>Kalit so'zlar</b>", "",
    `Jami: ${kw.n || 0} (sizniki: ${kw.custom || 0}) · qidirilgan: ${kw.done || 0}`,
    "Har bir so'z 30 kunda bir qayta qidiriladi.", "",
    "<b>Eng ko'p yangi kanal bergan:</b>", top.length ? top.map((r) => `• ${esc(r.q)} — ${r.found}`).join("\n") : "—", "",
    "<b>Oxirgi qidirilganlar:</b>", recent.length ? recent.map((r) => `• ${esc(r.q)} — ${r.found} (${fmtDate(r.last_run, true)})`).join("\n") : "—",
  ];
  return ctx.show(lines.join("\n"), kb([[["➕ So'z qo'shish", "kwa"]], [["⬅️ Orqaga", "m"]]]));
}

async function cardView(ctx, username, note = "") {
  const c = await ctx.db.one("SELECT * FROM channels WHERE username=?", username);
  if (!c) return ctx.show(`@${esc(username)} ro'yxatda yo'q.`, backKb());
  const lines = [
    `📢 <b>${esc(c.title || c.username)}</b>`, `https://t.me/${esc(c.username)}`, "",
    `Viloyat: ${esc(rname(c.region))}${c.region_manual ? " (qo'lda)" : ""}`,
    `Ish kanali: ${c.is_job == null ? "hali tekshirilmagan" : c.is_job ? "ha" : "yo'q"}${c.job_score != null ? ` (vakansiya postlari ${Math.round(c.job_score * 100)}%)` : ""}`,
    `Kunlik postlar: <b>${c.ppd ?? "—"}</b> · 7 kunda: ${c.posts_7d ?? "—"}`,
    `O'rtacha ko'rishlar: ${fmtNum(c.avg_views) || "—"} · obunachilar: ${fmtNum(c.subs) || "—"}`,
    `Oxirgi post: ${fmtDate(c.last_post_at, true) || "—"}`,
    `Asl manba: ${c.original == null ? "—" : Math.round(c.original * 100) + "%"} · admin: ${esc(c.admin || "—")}`,
    `Holat: <b>${esc(STATUSES[c.status] || c.status)}</b>`,
    `Tekshirilgan: ${fmtDate(c.checked_at, true) || "hali yo'q"}${c.err ? ` (xato: ${esc(c.err)})` : ""}`,
  ];
  if (c.is_svc) {
    const offers = await ctx.db.all("SELECT * FROM offers WHERE username=? AND kind='subs' ORDER BY post_date DESC LIMIT 6", c.username);
    lines.push("", `💰 <b>Xizmat narxlari</b> · holat: ${esc(SVC_STATUSES[c.svc_status] || SVC_STATUSES.yangi)}`);
    for (const o of offers) {
      lines.push(`• 1000 ta odam: <b>${fmtMoney(o.price)}</b> (${esc(o.method || "")}) — ${esc(o.tiers || "")}`);
    }
    const g = (await adminGroups(ctx.db)).get(c.username);
    if (g) lines.push("", `👥 Shu adminning boshqa xizmatlari: ${g.siblings.map((x) => "@" + esc(x)).join(", ")}`);
    if (g?.firib.length) lines.push(`⚠️ Ulardan ${g.firib.map((x) => "@" + esc(x)).join(", ")} «Firibgar» deb belgilangan — ehtiyot bo'ling!`);
    const ords = await ctx.db.all("SELECT * FROM orders WHERE svc=? ORDER BY at DESC LIMIT 3", c.username);
    if (ords.length) lines.push("", "🧪 <b>Sinov buyurtmalar:</b>", ...ords.map((o) => `• ${fmtDate(o.at)} → @${esc(o.target)}, ${o.qty} ta: ${o.done_at ? esc(resultLine(o)) : `kuzatilmoqda (boshida ${o.base ?? "—"}, hozir ${o.cur ?? "—"})`}`));
  }
  if (note) lines.push("", note);
  if (c.is_svc) {
    const ss = Object.entries(SVC_STATUSES).map(([k, v]) => [(c.svc_status === k ? "• " : "") + v, `ss:${c.username}:${k}`]);
    return ctx.show(lines.join("\n"), kb([...grid(ss, (x) => x, 2), [["🧪 Sinov buyurtma", `ob:${c.username}`], ["✉️ Adminga xabar", `am:${c.username}`]],
      [["🔄 Qayta o'lchash", `re:${c.username}`], ["💰 Narxlar", "sv"]], [["⬅️ Menyu", "m"]]]));
  }
  const st = Object.entries(STATUSES).map(([k, v]) => [(c.status === k ? "• " : "") + v, `st:${c.username}:${k}`]);
  return ctx.show(lines.join("\n"), kb([...grid(st, (x) => x, 3), [["📍 Viloyat", `rgp:${c.username}`], ["🔄 Qayta o'lchash", `re:${c.username}`]], [["⬅️ Menyu", "m"]]]));
}

// ---------------------------------------------------------------- matn kiritish
function usernamesFrom(msg) {
  const out = new Set();
  const origin = msg.forward_origin?.chat || msg.forward_from_chat;
  if (origin?.username) out.add(origin.username.toLowerCase());
  const text = msg.text || msg.caption || "";
  for (const m of text.matchAll(/(?:https?:\/\/)?(?:t|telegram)\.me\/(?:s\/)?([A-Za-z]\w{3,31})/gi)) if (!/^(addlist|joinchat)$/i.test(m[1])) out.add(m[1].toLowerCase());
  for (const m of text.matchAll(/(?<![\w@])@([A-Za-z]\w{3,31})\b/g)) out.add(m[1].toLowerCase());
  const lists = [...text.matchAll(/t\.me\/addlist\/([\w-]{6,})/gi)].map((m) => m[1]);
  return { users: [...out], lists };
}

async function addChannels(ctx, msg) {
  const all = usernamesFrom(msg);
  const lists = all.lists;
  // @..._bot — kanal emas: bot tavsifidagi kanallar tekshiriladi
  const botNames = all.users.filter((u) => u.endsWith("bot"));
  const users = all.users.filter((u) => !u.endsWith("bot"));
  if (!users.length && !lists.length && !botNames.length) return menu(ctx);
  if (botNames.length) {
    await ctx.db.addBots(botNames, "qo'lda");
    await ctx.db.run(`UPDATE bots SET checked_at=NULL WHERE username IN (${botNames.map(() => "?").join(",")})`, ...botNames);
  }
  const added = await ctx.db.addCandidates(users, "qo'lda");
  if (users.length) await ctx.db.run(`UPDATE channels SET next_check=0 WHERE username IN (${users.map(() => "?").join(",")})`, ...users);
  await ctx.db.addAddlists(lists);
  await ctx.db.setState(ctx.chatId, null);
  const parts = [];
  // uzatilgan narx posti: kanal ochiq bo'lmasa ham narxlar shu postdan olinadi
  const origin = msg.forward_origin?.chat || msg.forward_from_chat;
  const postText = msg.text || msg.caption || "";
  if (origin?.username && parseOffer(postText, { self: origin.username })) {
    const u = origin.username.toLowerCase();
    const id = msg.forward_origin?.message_id || msg.forward_from_message_id || null;
    const saved = await saveOffers(ctx.db, u, [{ id, text: postText, date: msg.forward_origin?.date || msg.forward_date || now() }]);
    if (saved) {
      await ctx.db.run("UPDATE channels SET is_svc=1, title=COALESCE(title, ?) WHERE username=?", origin.title || null, u);
      parts.push(`💰 Narx posti o'qildi: @${esc(u)} xizmatlar ro'yxatiga qo'shildi («💰 Odam qo'shish narxlari»).`);
    }
  }
  if (botNames.length) parts.push(`🎬 ${botNames.length} ta bot qabul qilindi — tavsifidagi kanallar 1–5 daqiqada tekshiriladi.`);
  if (users.length) parts.push(`✅ ${users.length} ta kanal qabul qilindi (${added} tasi yangi). 1–5 daqiqada o'lchanadi.`);
  if (lists.length) parts.push(`📁 ${lists.length} ta papka qo'shildi — profil ulangan bo'lsa, ichidagi kanallar olinadi.`);
  return ctx.reply(parts.join("\n"), kb([[["➕ Yana qo'shish", "add"], ["⬅️ Menyu", "m"]]]));
}

const INPUTS = {
  offer_text: async (ctx, st, msg) => {
    const v = (msg.text || "").trim();
    if (v.length < 20 || v.length > 1500) return ctx.reply("Matn 20–1500 belgi bo'lsin. Qaytadan yuboring.");
    await ctx.db.set("offer_text", v);
    await ctx.db.setState(ctx.chatId, null);
    return sheetView(ctx, "✅ Taklif matni saqlandi. Jadvaldagi «Shartnoma» varag'ida keyingi yangilanishda chiqadi.");
  },
  g_client_id: async (ctx, st, msg) => {
    const v = (msg.text || "").trim();
    await ctx.deleteIncoming();
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(v)) return ctx.reply("Client ID <code>….apps.googleusercontent.com</code> bilan tugaydi. Qaytadan yuboring.");
    await ctx.db.setState(ctx.chatId, { action: "g_client_secret", id: v });
    return ctx.reply("🔑 Endi <b>Client secret</b> ni yuboring.\n" + SECRET_NOTE);
  },
  g_client_secret: async (ctx, st, msg) => {
    const v = (msg.text || "").trim();
    await ctx.deleteIncoming();
    if (!/^[\w-]{20,80}$/.test(v)) return ctx.reply("Bu Client secret'ga o'xshamaydi (odatda GOCSPX- bilan boshlanadi). Qaytadan yuboring.");
    await ctx.db.set("g_client_id", st.id);
    await ctx.db.set("g_client_secret", v);
    await ctx.db.setState(ctx.chatId, null);
    return sheetView(ctx, "✅ Saqlandi. Endi «🔗 Google'ni ulash» ni bosing.");
  },
  ch_add: (ctx, st, msg) => addChannels(ctx, msg),
  ord_target: async (ctx, st, msg) => {
    const { users } = usernamesFrom(msg);
    if (!users.length) return ctx.reply("Kanal @username'ini yoki t.me havolasini yuboring.");
    await ctx.db.setState(ctx.chatId, { action: "ord_qty", svc: st.svc, target: cleanUser(users[0]) });
    return ctx.reply(`🧪 @${esc(st.svc)} → @${esc(users[0])}\n\n<b>Nechta odam</b> buyurtma qildingiz? Faqat sonini yozing, masalan <code>1000</code>.\n\n<i>Bekor qilish: /cancel</i>`);
  },
  ord_qty: async (ctx, st, msg) => {
    const qty = parseAmount(msg.text);
    if (!qty || qty < 10 || qty > 1e6) return ctx.reply("Sonini yozing, masalan <code>1000</code>.");
    await ctx.db.setState(ctx.chatId, { ...st, action: "ord_paid", qty });
    return ctx.reply("💵 <b>Qancha to'ladingiz</b> (so'mda)? Masalan <code>120000</code> yoki <code>120 ming</code>. Hali to'lamagan bo'lsangiz — kelishilgan summani yozing.\n\n<i>Bekor qilish: /cancel</i>");
  },
  ord_paid: async (ctx, st, msg) => {
    const paid = parseAmount(msg.text);
    if (paid == null || paid < 0 || paid > 1e10) return ctx.reply("Summani raqamda yozing, masalan <code>120000</code>.");
    await ctx.db.setState(ctx.chatId, null);
    const r = await createOrder(ctx.app, { svc: st.svc, target: st.target, qty: st.qty, paid });
    return ctx.reply([`✅ Sinov buyurtma #${r.id} yozildi: @${esc(st.svc)} → @${esc(st.target)}, ${st.qty} ta, ${fmtMoney(paid)}.`,
      r.base != null ? `Hozirgi obunachilar: <b>${r.base}</b> — boshlang'ich deb olindi.` : "⚠️ Kanal obunachilarini o'qib bo'lmadi (kanal ochiq bo'lishi kerak). Bot keyinroq yana urinadi.",
      `Bot har 6 soatda tekshiradi, ${ORDER_DAYS} kundan keyin natijani yuboradi.`].join("\n"),
      kb([[["🧪 Buyurtmalar", "ol"], ["📢 Xizmat kartasi", `cd:${st.svc}`]]]));
  },
  svc_msg: async (ctx, st, msg) => {
    const v = (msg.text || "").trim();
    if (v.length < 20 || v.length > 3000) return ctx.reply("Matn 20–3000 belgi bo'lsin.");
    await ctx.db.set("svc_msg_text", v);
    await ctx.db.setState(ctx.chatId, null);
    return svcView(ctx, "✅ Xabar matni saqlandi. Jadvalda keyingi yangilanishda chiqadi.");
  },
  card: async (ctx, st, msg) => {
    const { users } = usernamesFrom(msg);
    if (!users.length) return ctx.reply("@username yoki t.me havolasini yuboring.");
    await ctx.db.setState(ctx.chatId, null);
    const c = await ctx.db.one("SELECT username FROM channels WHERE username=?", users[0]);
    if (!c) {
      await ctx.db.addCandidates([users[0]], "qo'lda");
      return ctx.reply(`@${esc(users[0])} ro'yxatda yo'q edi — qo'shildi va 1–5 daqiqada o'lchanadi.`, kb([[["🔎 Kartani ochish", `cd:${users[0]}`]]]));
    }
    return cardView(ctx, users[0]);
  },
  kw_add: async (ctx, st, msg) => {
    const words = (msg.text || "").split("\n").map((s) => s.trim()).filter((s) => s.length >= 3 && s.length <= 64);
    if (!words.length) return ctx.reply("Har bir so'z 3–64 belgidan iborat bo'lsin.");
    await ctx.db.batch(words.map((w) => ["INSERT INTO keywords(q, kind, custom) VALUES(?, 'qo''lda', 1) ON CONFLICT(q) DO UPDATE SET custom=1, last_run=0", w]));
    await ctx.db.setState(ctx.chatId, null);
    return ctx.reply(`✅ ${words.length} ta so'z qo'shildi va navbatning boshiga qo'yildi.`, kb([[["🔤 Kalit so'zlar", "kw"], ["⬅️ Menyu", "m"]]]));
  },
  mt_api_id: async (ctx, st, msg) => {
    const v = (msg.text || "").trim();
    await ctx.deleteIncoming();
    if (!/^\d{4,12}$/.test(v)) return ctx.reply("api id faqat raqamlardan iborat bo'ladi. Qaytadan yuboring.");
    await ctx.db.setState(ctx.chatId, { action: "mt_api_hash", apiId: Number(v) });
    return ctx.reply("🔑 <b>2/4.</b> Endi <b>api hash</b> ni yuboring (32 ta belgi).\n" + SECRET_NOTE);
  },
  mt_api_hash: async (ctx, st, msg) => {
    const v = (msg.text || "").trim();
    await ctx.deleteIncoming();
    if (!/^[0-9a-f]{32}$/i.test(v)) return ctx.reply("api hash 32 ta belgidan (0-9, a-f) iborat bo'ladi. Qaytadan yuboring.");
    await ctx.db.setState(ctx.chatId, { action: "mt_phone", apiId: st.apiId, apiHash: v.toLowerCase() });
    return ctx.reply("🔑 <b>3/4.</b> Zaxira profilning <b>telefon raqamini</b> yuboring, masalan <code>+998901234567</code>.\n" + SECRET_NOTE);
  },
  mt_phone: async (ctx, st, msg) => {
    let v = (msg.text || "").replace(/[^\d+]/g, "");
    await ctx.deleteIncoming();
    if (/^\d{9}$/.test(v)) v = "+998" + v;
    if (!v.startsWith("+")) v = "+" + v;
    if (!/^\+\d{10,15}$/.test(v)) return ctx.reply("Raqamni xalqaro ko'rinishda yuboring, masalan <code>+998901234567</code>.");
    try {
      await ctx.app.mt.sendCode(st.apiId, st.apiHash, v);
    } catch (e) {
      await ctx.db.setState(ctx.chatId, null);
      return ctx.reply(`❌ Kod yuborilmadi: ${esc(e.message)}`, kb([[["🔑 Qaytadan", "pfc"], ["⬅️ Menyu", "m"]]]));
    }
    await ctx.db.setState(ctx.chatId, { action: "mt_code" });
    return ctx.reply("🔑 <b>4/4.</b> Telegram zaxira profilga kirish kodini yubordi.\n\n"
      + "Kodni <b>chiziqcha bilan</b> yozing, masalan <code>1-2-3-4-5</code>. Kodni o'zgartirmasdan yuborsangiz, Telegram uni bekor qiladi.\n" + SECRET_NOTE);
  },
  mt_code: async (ctx, st, msg) => {
    const code = (msg.text || "").replace(/\D/g, "");
    await ctx.deleteIncoming();
    if (!/^\d{5,6}$/.test(code)) return ctx.reply("Kod 5–6 ta raqamdan iborat. Chiziqcha bilan yozing: <code>1-2-3-4-5</code>.");
    try {
      const r = await ctx.app.mt.signIn(code);
      if (r.password) {
        await ctx.db.setState(ctx.chatId, { action: "mt_password" });
        return ctx.reply("🔐 Profilda ikki bosqichli parol bor. Parolni yuboring.\n" + SECRET_NOTE);
      }
      await ctx.db.setState(ctx.chatId, null);
      return profileView(ctx, "✅ Profil ulandi. Qidiruv 2–3 daqiqada boshlanadi.");
    } catch (e) {
      const again = e instanceof MTError && e.code === "PHONE_CODE_INVALID";
      if (!again) await ctx.db.setState(ctx.chatId, null);
      return ctx.reply(`❌ ${esc(e.message)}`, again ? null : kb([[["🔑 Qaytadan", "pfc"], ["⬅️ Menyu", "m"]]]));
    }
  },
  mt_password: async (ctx, st, msg) => {
    const pw = (msg.text || "").trim();
    await ctx.deleteIncoming();
    try {
      await ctx.app.mt.checkPassword(pw);
      await ctx.db.setState(ctx.chatId, null);
      return profileView(ctx, "✅ Profil ulandi. Qidiruv 2–3 daqiqada boshlanadi.");
    } catch (e) {
      if (e instanceof MTError && e.code === "PASSWORD_HASH_INVALID") return ctx.reply("❌ Parol noto'g'ri. Qaytadan yuboring.");
      await ctx.db.setState(ctx.chatId, null);
      return ctx.reply(`❌ ${esc(e.message)}`, kb([[["🔑 Qaytadan", "pfc"], ["⬅️ Menyu", "m"]]]));
    }
  },
};
export { REGIONS };
