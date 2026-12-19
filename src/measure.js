// Kanalni o'lchash: faollik (kunlik postlar), ko'rishlar, viloyat, ish kanalimi, asl manba ulushi.
// Ish kanali bo'lsa, postlaridagi boshqa kanallar ham nomzod sifatida qo'shiladi (zanjir usuli).
import { contactsIn, haramCount, jobScore, langOf } from "./classify.js";
import { saveOffers } from "./offers.js";
import { regionOf } from "./regions.js";
import { fetchChannel, fetchPage, htmlText, refsIn, TmeError } from "./tme.js";
import { DAY, now, textKey } from "./util.js";

/** Postlardan ko'rsatkichlar (sof funksiya — testlanadi). */
export function metrics(posts, subs, covered, t = now()) {
  const cutoff = t - 7 * DAY;
  const week = posts.filter((p) => p.date && p.date >= cutoff);
  let ppd;
  if (covered || !posts.length) ppd = week.length / 7;
  else {
    // 7 kun to'liq ko'rilmadi (juda faol kanal): ko'rilgan davr bo'yicha hisoblaymiz
    const span = Math.max((t - posts[0].date) / DAY, 0.25);
    ppd = posts.length / span;
  }
  const viewed = week.filter((p) => p.views != null && t - p.date >= 12 * 3600);
  const vs = (viewed.length ? viewed : posts.filter((p) => p.views != null).slice(0, -1)).map((p) => p.views);
  const avgViews = vs.length ? Math.round(vs.reduce((a, b) => a + b, 0) / vs.length) : null;
  const lastPost = posts.reduce((m, p) => Math.max(m, p.date || 0), 0) || null;
  return {
    posts_7d: covered ? week.length : Math.round(ppd * 7),
    ppd: Math.round(ppd * 10) / 10,
    avg_views: avgViews,
    engagement: avgViews != null && subs ? Math.round((avgViews / subs) * 1000) / 10 : null,
    last_post_at: lastPost,
  };
}

export const KINO_RE = /kino|film|serial|movie|multfilm|anime|dorama|кино|фильм|сериал|мульт/i;

/**
 * Bitta botning t.me sahifasini o'qiydi: tavsifidagi kanal va admin nomlari tekshirish navbatiga qo'shiladi
 * (kanal bo'lsa — nomzod; u yerda odam qo'shish narxlari bo'lsa, xizmatlar ro'yxatiga tushadi).
 */
export async function botStep(app, limit = 1) {
  const { db } = app;
  if (now() < Number(db.get("tme_skip_until") || 0)) return { skipped: "t.me cheklovi" };
  const rows = await db.all("SELECT username FROM bots WHERE checked_at IS NULL ORDER BY found_at LIMIT ?", limit);
  const out = { checked: 0, refs: 0 };
  for (const { username } of rows) {
    let r;
    try {
      r = await app.fetch(`https://t.me/${username}`, { headers: { "User-Agent": "Mozilla/5.0 (compatible; TelegramPreviewReader/1.0)", "Accept-Language": "en" }, redirect: "manual" });
    } catch (e) { return { ...out, error: String(e.message || e) }; }
    if (r.status === 429) { await db.set("tme_skip_until", now() + 300); return { ...out, limited: true }; }
    const html = r.status === 200 ? await r.text() : "";
    const title = /<div class="tgme_page_title"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1];
    const aboutHtml = /<div class="tgme_page_description[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] || "";
    out.refs += await applyBotText(db, username, htmlText(aboutHtml), aboutHtml);
    await db.run("UPDATE bots SET title=?, checked_at=?, err=? WHERE username=?",
      title ? htmlText(title).slice(0, 120) : null, now(), r.status === 200 ? null : `t.me ${r.status}`, username);
    out.checked++;
  }
  return out;
}

/** Bot tavsifidagi kanal/admin nomlari tekshirish navbatiga, boshqa botlar — botlar navbatiga. Qaytaradi: nomlar soni. */
export async function applyBotText(db, username, about, aboutHtml = "", { full = false } = {}) {
  const users = new Set(refsIn(aboutHtml).users);
  for (const m of String(about).matchAll(/(?:t|telegram)\.me\/([A-Za-z]\w{3,31})/gi)) users.add(m[1].toLowerCase());
  for (const m of String(about).matchAll(/(?<![\w@.])@([A-Za-z]\w{3,31})\b/g)) users.add(m[1].toLowerCase());
  users.delete(username);
  const list = [...users].filter((x) => !x.endsWith("bot") && !["addlist", "joinchat"].includes(x)).slice(0, 10);
  await db.addRefs(list, "kinobot");
  await db.addBots([...users].filter((x) => x.endsWith("bot")), "bot:" + username);
  const prev = full ? await db.one("SELECT about, refs FROM bots WHERE username=?", username) : null;
  const text = full && prev?.about ? `${prev.about}\n${about}` : about;
  await db.run("UPDATE bots SET about=?, refs=? WHERE username=?", text.slice(0, 800), list.length + (full ? prev?.refs || 0 : 0), username);
  return list.length;
}

/** Kanal o'z postiga bergan havolalar (ko'rilmagan, eskiroq postlar). */
export function ownPostLinks(u, sources, seen = []) {
  const have = new Set(seen.map((p) => p.id));
  const ids = new Set();
  const re = new RegExp(`(?:t|telegram)\\.me/(?:s/)?${u}/(\\d{1,7})`, "gi");
  for (const src of sources) for (const m of String(src || "").matchAll(re)) { const id = Number(m[1]); if (!have.has(id)) ids.add(id); }
  return [...ids].sort((a, b) => b - a);
}

/** Asl manba ulushi: kanal postlaridan qanchasi boshqa kanalda undan oldin chiqmagan. */
async function originalShare(db, username, posts) {
  const own = [];
  for (const p of posts) {
    if (!p.date) continue;
    const k = p.forwarded ? null : textKey(p.text);
    if (k) own.push([k, p.date]);
  }
  const forwarded = posts.filter((p) => p.forwarded).length;
  const uniq = [...new Map(own).entries()].slice(-80);
  if (!uniq.length) return forwarded ? 0 : null;
  await db.batch(uniq.map(([k, ts]) => ["INSERT OR IGNORE INTO post_keys(k, username, ts) VALUES(?, ?, ?)", k, username, ts]));
  const rows = await db.all(`SELECT k, MIN(ts) AS m FROM post_keys WHERE k IN (${uniq.map(() => "?").join(",")}) AND username<>? GROUP BY k`,
    ...uniq.map(([k]) => k), username);
  const earliestElse = new Map(rows.map((r) => [r.k, r.m]));
  let orig = 0;
  for (const [k, ts] of uniq) {
    const m = earliestElse.get(k);
    if (m == null || ts <= m + 60) orig++;
  }
  return Math.round((orig / (uniq.length + forwarded)) * 100) / 100;
}

/**
 * Bitta kanalni o'lchaydi va bazani yangilaydi. Qaytaradi: {ok, isJob} yoki {error, kind}.
 */
export async function measureChannel(app, row) {
  const { db } = app;
  const u = row.username;
  const t = now();
  let data;
  try {
    data = await fetchChannel(u, { fetchImpl: app.fetch, nowTs: t });
  } catch (e) {
    const kind = e instanceof TmeError ? e.kind : "temp";
    if (kind === "limit") return { error: e.message, kind };
    const fails = (row.fails || 0) + 1;
    const next = kind === "missing" ? t + 14 * DAY : t + Math.min(600 * 2 ** fails, DAY);
    await db.run("UPDATE channels SET fails=?, err=?, closed=?, checked_at=?, next_check=? WHERE username=?",
      fails, String(e.message || e).slice(0, 200), kind === "missing" ? 1 : row.closed || 0, t, next, u);
    return { error: e.message, kind };
  }
  const { info, posts, covered } = data;
  const texts = posts.map((p) => p.text).filter(Boolean);
  const job = jobScore({ title: info.title || "", about: info.about || "", username: u, posts });
  const m = metrics(posts, info.subs, covered, t);
  let region = row.region;
  // viloyat faqat ish kanallari uchun aniqlanadi (boshqalar jadvalga tushmaydi)
  if (!row.region_manual) region = !job.isJob ? null : regionOf({ title: info.title || "", about: info.about || "", username: u, posts: texts.slice(-30) }).region;
  const contacts = contactsIn(info.about, u);
  const admin = [...contacts.users.slice(0, 3), ...contacts.phones.slice(0, 2)].join(", ") || null;
  let original = row.original ?? null;
  if (job.isJob) {
    original = await originalShare(db, u, posts.filter((p) => p.date && p.date >= t - 7 * DAY));
    // zanjir: postlar va tavsifdagi boshqa kanallar, papkalar
    const users = new Set(), lists = new Set();
    for (const src of [info.aboutHtml, ...posts.slice(-40).map((p) => p.html)]) {
      const r = refsIn(src);
      r.users.forEach((x) => users.add(x));
      r.addlists.forEach((x) => lists.add(x));
    }
    for (const p of posts) if (p.fwdFrom) users.add(p.fwdFrom);
    users.delete(u);
    // tavsifdagi admin username'lari kanal emas — ularni nomzodga qo'shmaymiz
    for (const a of contacts.users) users.delete(a.slice(1).toLowerCase());
    await db.addRefs([...users].slice(0, 60));
    await db.addAddlists([...lists].slice(0, 10));
    if (info.subs != null) {
      await db.run("INSERT OR REPLACE INTO subs_hist(username, day, subs) VALUES(?, ?, ?)", u, Math.floor(t / DAY), info.subs);
    }
  }
  // ish kanali bo'lmasa — odam qo'shish / reklama xizmati narxlari bormi
  let isSvc = 0;
  const isKino = !job.isJob && KINO_RE.test(`${info.title || ""} ${info.about || ""} ${u}`) ? 1 : 0;
  if (!job.isJob) {
    // kino kanallar o'z botini ko'rsatadi — bot tavsifida esa egasining (xizmat) kanali bo'ladi
    if (isKino) {
      const bots = new Set();
      for (const src of [info.about, ...posts.slice(-20).map((p) => p.text)]) for (const m of String(src || "").matchAll(/@([A-Za-z]\w{2,29}bot)\b/gi)) bots.add(m[1]);
      for (const src of [info.aboutHtml, ...posts.slice(-20).map((p) => p.html)]) for (const m of String(src || "").matchAll(/t\.me\/([A-Za-z]\w{2,29}bot)\b/gi)) bots.add(m[1]);
      try { await db.addBots([...bots].slice(0, 10), "kanal:" + u); } catch { /* */ }
    }
    try {
      isSvc = (await saveOffers(db, u, posts, { viaBot: isKino })) > 0 ? 1 : 0;
      // narxlar eski postda bo'lsa: tavsif yoki postlardagi o'z postiga havola (masalan "Narxlar: t.me/kanal/15")
      if (!isSvc) {
        const ids = ownPostLinks(u, [info.aboutHtml, info.about, ...posts.slice(-20).map((p) => p.html)], posts);
        for (const id of ids.slice(0, 2)) {
          const page = await fetchPage(u, { before: id + 1, fetchImpl: app.fetch });
          const p = page.posts.filter((x) => x.id === id);
          if (p.length && (await saveOffers(db, u, p, { viaBot: isKino })) > 0) { isSvc = 1; break; }
        }
      }
    } catch { /* narx tahlili o'lchashni to'xtatmasin */ }
    if (!isSvc) isSvc = (await db.one("SELECT 1 AS x FROM offers WHERE username=? LIMIT 1", u)) ? 1 : 0;
  }
  const hours = Number(app.db.get("recheck_hours")) || 24;
  const next = job.isJob || isSvc ? t + hours * 3600 : t + 30 * DAY;
  await db.run(
    `UPDATE channels SET title=?, about=?, subs=?, region=?, lang=?, is_job=?, job_score=?, sample=?, posts_7d=?, ppd=?,
     avg_views=?, engagement=?, last_post_at=?, haram=?, original=?, admin=?, is_svc=?, is_kino=?, checked_at=?, next_check=?, fails=0, err=NULL, closed=0
     WHERE username=?`,
    info.title, (info.about || "").slice(0, 500), info.subs, region, texts.length ? langOf(texts.slice(-20)) : null,
    job.isJob, job.score, job.sample, m.posts_7d, m.ppd, m.avg_views, m.engagement, m.last_post_at,
    haramCount(texts.slice(-30)), original, admin, isSvc, isKino, t, next, u);
  return { ok: true, isJob: job.isJob, isSvc };
}

/**
 * Postlarda tilga olingan nomlarni bot orqali tekshiradi: faqat ochiq kanallar nomzod bo'ladi
 * (vakansiyadagi ish beruvchi kontaktlari — odamlar — o'tkazib yuboriladi).
 */
export async function verifyRefs(app, limit = 10) {
  const { db, bot } = app;
  // kino bot tavsifidan kelganlar birinchi (zanjir navbati minglab bo'lishi mumkin)
  const rows = await db.all("SELECT username, src FROM refs WHERE kind='pending' ORDER BY src IS NULL, at LIMIT ?", limit);
  const out = { checked: 0, channels: 0, via: { bot: 0, tme: 0 } };
  for (const { username, src } of rows) {
    let kind = null;
    // 1) Bot API (tez). Telegram nom bo'yicha qidirishni cheklasa (429) — ko'rsatilgan vaqtgacha t.me orqali
    if (now() >= Number(db.get("refs_api_skip_until") || 0)) {
      try {
        const chat = await bot.call("getChat", { chat_id: "@" + username });
        kind = chat?.type === "channel" ? "channel" : "other";
        out.via.bot++;
      } catch (e) {
        if (e.code === 429) await db.set("refs_api_skip_until", now() + Math.max(Number(e.retryAfter) || 0, 600));
        else if (e.code === 400) { kind = "other"; out.via.bot++; } // chat not found — odam, bot yoki yo'q nom
        // boshqa xato — t.me orqali
      }
    }
    // 2) t.me/s/<nom>: ochiq kanal bo'lsa sahifa chiqadi, odam/bot/yopiq bo'lsa — yo'q
    if (!kind) {
      if (now() < Number(db.get("tme_skip_until") || 0)) break;
      try {
        await fetchPage(username, { fetchImpl: app.fetch });
        kind = "channel";
      } catch (e) {
        if (e.kind === "limit") { await db.set("tme_skip_until", now() + 300); break; }
        if (e.kind !== "missing") break; // aloqa yo'q — keyinroq
        kind = "other";
      }
      out.via.tme++;
    }
    await db.run("UPDATE refs SET kind=?, at=? WHERE username=?", kind, now(), username);
    if (kind === "channel") { out.channels += await db.addCandidates([username], src || "zanjir"); }
    out.checked++;
  }
  return out;
}

/** Navbatdagi kanallarni o'lchaydi. t.me cheklov qo'ysa to'xtaydi. */
export async function measureStep(app, limit) {
  const { db } = app;
  if (now() < Number(db.get("tme_skip_until") || 0)) return { skipped: "t.me cheklovi" };
  const rows = await db.all("SELECT * FROM channels WHERE next_check<=? ORDER BY next_check, found_at LIMIT ?", now(), limit);
  const out = { measured: 0, jobs: 0, errors: 0 };
  for (const row of rows) {
    const r = await measureChannel(app, row);
    if (r.kind === "limit") { await db.set("tme_skip_until", now() + 300); out.limited = true; break; }
    if (r.error) out.errors++;
    else { out.measured++; out.jobs += r.isJob; }
  }
  return out;
}
