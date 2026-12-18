// Ochiq kanalni t.me/s/<username> sahifasi orqali o'qish: nom, tavsif, obunachilar, postlar.
import { parseCount, unescapeHtml } from "./util.js";

const UA = "Mozilla/5.0 (compatible; TelegramPreviewReader/1.0)";

export class TmeError extends Error {
  constructor(msg, kind = "temp") {
    super(msg);
    this.kind = kind; // "temp" | "missing" (kanal yo'q yoki ochiq ko'rinishi o'chirilgan) | "limit"
  }
}

export function htmlText(html) {
  return unescapeHtml(String(html || "").replace(/<br\s*\/?>/g, "\n").replace(/<[^>]+>/g, "")).replace(/\u00a0/g, " ").trim();
}

/** Kanal sarlavhasi bloki. */
export function parseInfo(html) {
  const title = /<div class="tgme_channel_info_header_title"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1]
    ?? /<meta property="og:title" content="([^"]*)"/.exec(html)?.[1];
  const aboutHtml = /<div class="tgme_channel_info_description"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1];
  const about = aboutHtml != null ? htmlText(aboutHtml) : htmlText(/<meta property="og:description" content="([^"]*)"/.exec(html)?.[1] || "");
  let subs = null;
  for (const m of html.matchAll(/<span class="counter_value">([^<]+)<\/span>\s*<span class="counter_type">([^<]+)<\/span>/g)) {
    if (/subscriber|member|подписчик|участник/i.test(m[2])) subs = parseCount(m[1]);
  }
  if (subs == null) {
    const m = /([\d\s.,]+[KM]?)\s*(?:subscribers|members)/i.exec(/<div class="tgme_page_extra">([\s\S]*?)<\/div>/.exec(html)?.[1] || "");
    if (m) subs = parseCount(m[1].replace(/\s/g, ""));
  }
  return { title: title != null ? htmlText(title) : null, about, aboutHtml: aboutHtml || "", subs };
}

/** Postlar: [{id, text, html, date, views, forwarded}] id bo'yicha o'sish tartibida. */
export function parsePosts(html) {
  const posts = [];
  for (const p of String(html).split('class="tgme_widget_message_wrap').slice(1)) {
    const id = /data-post="[^"/]+\/(\d+)"/.exec(p)?.[1];
    if (!id || p.includes("service_message")) continue;
    const textHtml = /<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(p)?.[1] || "";
    const date = /<time[^>]*datetime="([^"]+)"/.exec(p)?.[1];
    posts.push({
      id: +id,
      text: htmlText(textHtml),
      html: textHtml,
      date: date ? Math.floor(Date.parse(date) / 1000) : null,
      views: parseCount(/tgme_widget_message_views">([^<]+)</.exec(p)?.[1]),
      forwarded: p.includes("tgme_widget_message_forwarded_from"),
      fwdFrom: /tgme_widget_message_forwarded_from_name"[^>]*href="https?:\/\/t\.me\/([A-Za-z]\w{3,31})/.exec(p)?.[1]?.toLowerCase() || null,
    });
  }
  return posts.sort((a, b) => a.id - b.id);
}

const SKIP_USERS = new Set(["addlist", "joinchat", "share", "iv", "proxy", "socks", "s", "c", "boost", "telegram", "contact", "bot", "login", "setlanguage", "addstickers", "addemoji"]);

/** Matn/HTML ichidagi boshqa kanallarga ishoralar: username'lar va papka (addlist) kodlari. */
export function refsIn(html) {
  const users = new Set();
  const addlists = new Set();
  const s = unescapeHtml(String(html || ""));
  // "…" bilan tugagan havola — Telegram qisqartirib ko'rsatgan matn, to'liq kod href ichida bo'ladi
  for (const m of s.matchAll(/(?:https?:\/\/)?(?:t|telegram)\.me\/addlist\/([\w-]{6,})(…|\.\.\.)?/gi)) if (!m[2]) addlists.add(m[1]);
  for (const a of [...addlists]) if ([...addlists].some((b) => b !== a && b.startsWith(a))) addlists.delete(a);
  for (const m of s.matchAll(/(?:https?:\/\/)?(?:t|telegram)\.me\/(?:s\/)?([A-Za-z]\w{3,31})/gi)) {
    const u = m[1].toLowerCase();
    if (!SKIP_USERS.has(u)) users.add(u);
  }
  for (const m of s.replace(/<[^>]+>/g, " ").matchAll(/(?<![\w@.])@([A-Za-z]\w{3,31})\b/g)) users.add(m[1].toLowerCase());
  for (const u of users) if (u.endsWith("bot")) users.delete(u);
  return { users: [...users], addlists: [...addlists] };
}

/** Bitta sahifa. before — shu post raqamidan oldingilar. */
export async function fetchPage(username, { before = null, fetchImpl = fetch } = {}) {
  const url = `https://t.me/s/${username}` + (before ? `?before=${before}` : "");
  let r;
  try {
    r = await fetchImpl(url, { headers: { "User-Agent": UA, "Accept-Language": "en" }, redirect: "manual" });
  } catch (e) {
    throw new TmeError(`t.me bilan aloqa yo'q: ${e.message || e}`);
  }
  if (r.status === 301 || r.status === 302) throw new TmeError("kanal ochiq emas (preview o'chirilgan) yoki guruh", "missing");
  if (r.status === 429) throw new TmeError("t.me cheklovi (429)", "limit");
  if (r.status === 404) throw new TmeError("kanal topilmadi", "missing");
  if (r.status !== 200) throw new TmeError(`t.me javobi ${r.status}`);
  const html = await r.text();
  if (!html.includes("tgme_channel_info") && !html.includes("tgme_widget_message")) throw new TmeError("kanal topilmadi yoki ochiq emas", "missing");
  return { html, info: before ? null : parseInfo(html), posts: parsePosts(html) };
}

/**
 * Kanalni o'lchash uchun kerakli postlarni yig'adi: oxirgi 7 kun qamrab olinguncha (ko'pi bilan maxPages sahifa).
 * Natija: {info, posts, covered} — covered=true bo'lsa 7 kun to'liq ko'rilgan.
 */
export async function fetchChannel(username, { days = 7, maxPages = 4, fetchImpl = fetch, nowTs = Math.floor(Date.now() / 1000) } = {}) {
  const first = await fetchPage(username, { fetchImpl });
  const all = [...first.posts];
  const cutoff = nowTs - days * 86400;
  let pages = 1;
  let covered = !all.length || all[0].date == null || all[0].date < cutoff;
  while (!covered && pages < maxPages) {
    const page = await fetchPage(username, { before: all[0].id, fetchImpl });
    pages++;
    const older = page.posts.filter((p) => p.id < all[0].id);
    if (!older.length) { covered = true; break; }
    all.unshift(...older);
    covered = all[0].date < cutoff;
  }
  if (!covered && all.length && all[0].id <= 1) covered = true; // kanal boshigacha yetildi
  return { info: first.info, posts: all, covered, pages };
}
