// Tahlillar: raqib ish kanallarining haftalik o'sishi va odam qo'shish xizmatlarining narx/ishonch reytingi.
import { fmtMoney, isOld } from "./offers.js";
import { adminGroups, orderResult, verdict } from "./orders.js";
import { REGIONS, rname } from "./regions.js";
import { latestOffers } from "./svcsheet.js";
import { DAY, esc, fmtNum, now } from "./util.js";

// ------------------------------------------------------------------ raqiblar
const pct = (a, b) => (b ? Math.round(((a - b) / b) * 100) : null);
const sign = (n) => (n > 0 ? `+${fmtNum(n)}` : n < 0 ? `−${fmtNum(-n)}` : "0");

/**
 * Haftalik hisobot: har viloyatda eng katta ish kanallari, 7 kunlik o'sish, bizning o'rnimiz,
 * g'ayritabiiy tez o'sganlar (odam qo'shish xizmatidan foydalangan bo'lishi mumkin — shu xizmatni topish uchun belgi).
 */
export async function competitorReport(db) {
  const today = Math.floor(now() / DAY);
  const chans = await db.all("SELECT username, title, region, subs FROM channels WHERE is_job=1 AND closed=0 AND subs IS NOT NULL AND region IS NOT NULL AND region<>'noma'");
  if (!chans.length) return null;
  const hist = await db.all("SELECT username, day, subs FROM subs_hist WHERE day BETWEEN ? AND ?", today - 8, today);
  const by = new Map();
  for (const h of hist) {
    if (!by.has(h.username)) by.set(h.username, []);
    by.get(h.username).push(h);
  }
  const own = await db.all("SELECT username, title, subs, region FROM own");
  const ownSet = new Set(own.map((o) => o.username.toLowerCase()));
  const rows = chans.map((c) => {
    const h = (by.get(c.username) || []).sort((a, b) => a.day - b.day);
    const old = h.find((x) => x.day <= today - 6);
    const growth = old && old.subs ? c.subs - old.subs : null;
    // bir kunda 10% dan ko'p sakrash — tashqaridan qo'shilgan bo'lishi mumkin
    let jump = 0;
    for (let i = 1; i < h.length; i++) if (h[i - 1].subs && (h[i].subs - h[i - 1].subs) / h[i - 1].subs > jump) jump = (h[i].subs - h[i - 1].subs) / h[i - 1].subs;
    return { ...c, growth, gpct: old ? pct(c.subs, old.subs) : null, jump, ours: ownSet.has(c.username.toLowerCase()) };
  });
  // bizning kanallar channels jadvalida bo'lmasa ham qo'shiladi (own ma'lumotidan)
  for (const o of own) {
    if (!o.subs || !o.region || rows.some((r) => r.username.toLowerCase() === o.username.toLowerCase())) continue;
    rows.push({ username: o.username, title: o.title, region: o.region, subs: o.subs, growth: null, gpct: null, jump: 0, ours: true });
  }
  const lines = ["📊 <b>Raqib ish kanallari — haftalik hisobot</b>", ""];
  const ourLines = [];
  for (const r of [...REGIONS, { slug: "butun", name: "Butun O'zbekiston" }]) {
    const list = rows.filter((x) => x.region === r.slug).sort((a, b) => b.subs - a.subs);
    if (!list.length) continue;
    const mine = list.filter((x) => x.ours);
    for (const m of mine) {
      const rank = list.indexOf(m) + 1;
      const above = list[rank - 2];
      ourLines.push(`• ${esc(r.name)}: @${esc(m.username)} — <b>${rank}-o'rin</b> (${list.length} ta ichida), ${fmtNum(m.subs)} obunachi${m.growth != null ? ` (${sign(m.growth)} hafta)` : ""}`
        + (above ? `\n   oldingi: @${esc(above.username)} — ${fmtNum(above.subs - m.subs)} ta ko'p` : ""));
    }
  }
  if (ourLines.length) lines.push("🏁 <b>Bizning o'rnimiz:</b>", ...ourLines, "");
  const growers = rows.filter((x) => !x.ours && x.growth != null && x.growth > 0).sort((a, b) => b.growth - a.growth).slice(0, 8);
  if (growers.length) {
    lines.push("📈 <b>Eng tez o'sganlar (7 kun):</b>");
    for (const g of growers) lines.push(`• @${esc(g.username)} (${esc(rname(g.region))}) — ${sign(g.growth)} (${g.gpct}%) → ${fmtNum(g.subs)}`);
    lines.push("");
  }
  const odd = rows.filter((x) => !x.ours && x.subs >= 1000 && ((x.gpct ?? 0) >= 20 || x.jump >= 0.1)).slice(0, 6);
  if (odd.length) {
    lines.push("🚀 <b>G'ayritabiiy tez o'sish</b> — odam qo'shish xizmatidan foydalangan bo'lishi mumkin:");
    for (const o of odd) lines.push(`• @${esc(o.username)} — ${o.gpct != null ? `${o.gpct}% hafta` : ""}${o.jump >= 0.1 ? `${o.gpct != null ? ", " : ""}bir kunda +${Math.round(o.jump * 100)}%` : ""}`);
    lines.push("<i>Ularning postlarida qaysi xizmat reklamasi borligini ko'rib, o'sha xizmatni sinab ko'rish mumkin.</i>", "");
  }
  const big = rows.filter((x) => !x.ours).sort((a, b) => b.subs - a.subs).slice(0, 5);
  if (big.length) lines.push("👑 <b>Eng katta raqiblar:</b>", ...big.map((b) => `• @${esc(b.username)} (${esc(rname(b.region))}) — ${fmtNum(b.subs)}`));
  return lines.join("\n").trim();
}

/** Dushanba 10:00 dan keyin, haftada bir marta adminga. */
export async function weeklyCompetitors(app) {
  const { db } = app;
  const local = new Date((now() + 5 * 3600) * 1000);
  const week = `${local.getUTCFullYear()}-${Math.floor((Math.floor(now() / DAY) + 3) / 7)}`;
  if (local.getUTCDay() !== 1 || local.getUTCHours() < 10 || db.get("comp_week") === week || db.get("comp_report") === false) return 0;
  await db.set("comp_week", week);
  const text = await competitorReport(db);
  if (text) await app.notify(text);
  return text ? 1 : 0;
}

// ------------------------------------------------------------------ xizmatlar reytingi
/**
 * Ishonch balli (0–100): admin bergan holat, sinov buyurtma natijasi, narx qancha vaqtdan beri turibdi,
 * kanal kattaligi, ogohlantirishlar, bir xil admin «firibgar» xizmatlari bilan bog'liqligi va bozordan juda arzonligi.
 */
export function trustOf(o, { median, orders = [], group = null }) {
  let t = 50;
  const why = [];
  if (o.svc_status === "yaxshi") { t += 30; why.push("✅ sinalgan"); }
  if (o.svc_status === "yomon") { t -= 30; why.push("👎 sinovda yomon"); }
  if (o.svc_status === "boglanildi") t += 5;
  const last = orders.find((x) => x.done_at);
  if (last) {
    const v = verdict(last);
    if (v.code === "yaxshi") { t += 20; why.push("🧪 sinov: yaxshi"); }
    else if (v.code) { t -= 25; why.push("🧪 sinov: " + v.text); }
  }
  if (o.first_seen && o.last_seen && o.last_seen - o.first_seen > 30 * DAY) { t += 10; why.push("1 oydan beri faol"); }
  if (isOld(o)) { t -= 15; why.push("eski narx"); }
  if (o.subs != null && o.subs >= 5000) t += 5;
  if (o.subs != null && o.subs < 500) { t -= 10; why.push("kanal kichik"); }
  if (o.warnings) { t -= 10; why.push("⚠️ " + o.warnings); }
  if (group?.firib?.length) { t -= 40; why.push("bir xil admin «firibgar» xizmat bilan"); }
  if (median && o.price < median * 0.4) { t -= 20; why.push("juda arzon — soxta obunachi xavfi"); }
  return { score: Math.max(0, Math.min(100, t)), why };
}

const stars = (s) => (s >= 80 ? "★★★" : s >= 60 ? "★★☆" : s >= 40 ? "★☆☆" : "☆☆☆");

export async function priceRanking(db) {
  const list = (await latestOffers(db, "subs")).filter((o) => o.svc_status !== "firibgar" && !o.closed && o.price > 0);
  if (!list.length) return { text: "🏆 <b>Narx reytingi</b>\n\nHali narxlar topilmadi.", list: [] };
  const prices = list.map((o) => o.price).sort((a, b) => a - b);
  const median = prices[Math.floor(prices.length / 2)];
  const groups = await adminGroups(db);
  const ords = await db.all("SELECT * FROM orders ORDER BY at DESC");
  const rated = list.map((o) => {
    const orders = ords.filter((x) => x.svc === o.username);
    const t = trustOf(o, { median, orders, group: groups.get(o.username) });
    const real = orders.map((x) => orderResult(x)?.realPrice).find(Boolean) || null;
    // haqiqiy narx: sinovda qolgan 1000 odam narxi bo'lsa — o'sha; aks holda ishonchga qarab tuzatilgan narx
    const value = (real || o.price) * (1 + (100 - t.score) / 100);
    const tier = t.score >= 60 ? 0 : t.score >= 40 ? 1 : 2;
    return { ...o, trust: t, real, value, tier };
  }).sort((a, b) => a.tier - b.tier || a.value - b.value);
  const lines = ["🏆 <b>Odam qo'shish: 1000 ta jonli obunachi narxi</b>",
    `<i>Bozor o'rtachasi: ${fmtMoney(median)} · ${list.length} ta narx. Tartib: avval ishonchlilar, ichida — narx × ishonch (arzon, lekin shubhali — pastda).</i>`, ""];
  rated.slice(0, 12).forEach((o, i) => {
    lines.push(`${i + 1}. ${stars(o.trust.score)} <b>${fmtMoney(o.price)}</b>${o.real ? ` (sinovda haqiqiy: ${fmtMoney(o.real)})` : ""} — @${esc(o.username)}${o.audience === "yopiq" ? " · zayavka" : ""}`);
    if (o.trust.why.length) lines.push(`   <i>${esc(o.trust.why.slice(0, 3).join(" · "))}</i>`);
  });
  const cheap = rated.filter((o) => o.price < median * 0.4);
  if (cheap.length) lines.push("", `⚠️ ${cheap.length} ta xizmat bozordan 60%+ arzon — odatda bu bot/soxta obunachi. Avval kichik sinov buyurtma qiling.`);
  lines.push("", "★★★ — ishonchli · ★★☆ — o'rtacha · ★☆☆ — ehtiyot bo'ling · ☆☆☆ — tavsiya etilmaydi");
  return { text: lines.join("\n"), list: rated };
}
