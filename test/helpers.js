// Sinov yordamchilari: D1 o'rnida node:sqlite, soxta t.me va Telegram Bot API.
import { DatabaseSync } from "node:sqlite";

class Stmt {
  constructor(db, sql) { this.db = db; this.sql = sql; this.params = []; }
  bind(...p) { this.params = p.map((v) => (v === undefined ? null : typeof v === "boolean" ? Number(v) : v)); return this; }
  prep() { return this.db.prepare(this.sql); }
  async all() { const results = this.prep().all(...this.params); return { results, meta: { rows_read: results.length } }; }
  async first() { return this.prep().get(...this.params) ?? null; }
  async run() {
    const r = this.prep().run(...this.params);
    return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } };
  }
}

export class FakeD1 {
  constructor() { this.db = new DatabaseSync(":memory:"); }
  prepare(sql) { return new Stmt(this.db, sql); }
  async batch(stmts) {
    this.db.exec("BEGIN");
    try {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}

const escHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Soxta t.me: {username: {title, about, subs, posts: [{id, text, date, views}]}} */
export class FakeTme {
  constructor() { this.channels = {}; this.bots = {}; this.requests = []; }
  add(username, { title, about = "", subs = 1000 } = {}) { this.channels[username] = { title, about, subs, posts: [] }; return this.channels[username]; }
  page(username, before) {
    const c = this.channels[username];
    let posts = [...c.posts].sort((a, b) => a.id - b.id);
    if (before) posts = posts.filter((p) => p.id < before);
    posts = posts.slice(-20);
    const items = posts.map((p) => `<div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message" data-post="${username}/${p.id}">`
      + (p.fwd ? `<a class="tgme_widget_message_forwarded_from_name" href="https://t.me/${p.fwd}">X</a>` : "")
      + `<div class="tgme_widget_message_text js-message_text" dir="auto">${p.html ?? escHtml(p.text).replace(/\n/g, "<br/>")}</div>`
      + `<span class="tgme_widget_message_views">${p.views ?? 100}</span><time datetime="${new Date(p.date * 1000).toISOString()}" class="time">x</time></div></div>`).join("");
    return `<html><body><div class="tgme_channel_info"><div class="tgme_channel_info_header_title"><span dir="auto">${escHtml(c.title)}</span></div>`
      + `<div class="tgme_channel_info_description">${escHtml(c.about).replace(/\n/g, "<br/>")}</div>`
      + `<div class="tgme_channel_info_counters"><div class="tgme_channel_info_counter"><span class="counter_value">${c.subs}</span> <span class="counter_type">subscribers</span></div></div></div>`
      + `<section class="tgme_channel_history">${items}</section></body></html>`;
  }
}

/** Soxta Bot API. */
export class FakeTelegram {
  constructor() { this.calls = []; this.nextId = 100; this.channels = new Set(); }
  handle(method, body) {
    this.calls.push({ method, body });
    if (method === "sendMessage") return { message_id: this.nextId++, chat: { id: body.chat_id }, text: body.text };
    if (method === "getMe") return { id: 1, username: "kamol_search_helper_bot" };
    if (method === "getChat") {
      const u = String(body.chat_id).replace("@", "");
      if (this.channels.has(u)) return { id: -100, type: "channel", username: u };
      return { __error: [400, "Bad Request: chat not found"] };
    }
    return true;
  }
  sent(chatId) { return this.calls.filter((c) => c.method === "sendMessage" && (chatId == null || c.body.chat_id === chatId)); }
  last() { const s = this.calls.filter((c) => c.method === "sendMessage" || c.method === "editMessageText"); return s[s.length - 1]?.body; }
}

export function makeFetch(tme, tg) {
  return async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === "t.me") {
      tme.requests.push(url);
      const bm = /^\/(\w+)$/.exec(u.pathname);
      if (bm && tme.bots[bm[1]]) {
        const b = tme.bots[bm[1]];
        return new Response(`<html><div class="tgme_page_title" dir="auto"><span dir="auto">${escHtml(b.title)}</span></div><div class="tgme_page_description" dir="auto">${b.html}</div></html>`, { status: 200 });
      }
      const m = /^\/s\/(\w+)$/.exec(u.pathname);
      if (!m || !tme.channels[m[1]]) return new Response("", { status: 302, headers: { location: "https://t.me/" } });
      return new Response(tme.page(m[1], Number(u.searchParams.get("before")) || null), { status: 200 });
    }
    if (u.hostname === "api.telegram.org") {
      const method = u.pathname.split("/").pop();
      const body = init.body ? JSON.parse(init.body) : {};
      const result = tg.handle(method, body);
      if (result?.__error) return Response.json({ ok: false, error_code: result.__error[0], description: result.__error[1], parameters: result.__error[2] ? { retry_after: result.__error[2] } : undefined });
      return Response.json({ ok: true, result });
    }
    throw new Error("kutilmagan so'rov: " + url);
  };
}

export function makeEnv() {
  return { DB: new FakeD1(), BOT_TOKEN: "123:TEST", PUBLIC_URL: "https://kq.example" };
}

let upd = 1;
export const msg = (from, text, extra = {}) => ({ update_id: upd++, message: { message_id: upd, from: { id: from }, chat: { id: from, type: "private" }, text, ...extra } });
export const cbq = (from, data) => ({ update_id: upd++, callback_query: { id: String(upd), from: { id: from }, data, message: { message_id: 5, chat: { id: from, type: "private" } } } });
