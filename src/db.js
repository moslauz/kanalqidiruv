// D1 baza: jadvallar va sozlamalar.
import { now } from "./util.js";
import { utcDay } from "./usage.js";

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`,
  `CREATE TABLE IF NOT EXISTS channels (
    username TEXT PRIMARY KEY,
    title TEXT, about TEXT, subs INTEGER,
    region TEXT, region_manual INTEGER NOT NULL DEFAULT 0, lang TEXT,
    is_job INTEGER, job_score REAL, sample INTEGER,
    posts_7d INTEGER, ppd REAL, avg_views INTEGER, engagement REAL, last_post_at INTEGER,
    haram INTEGER, original REAL, admin TEXT,
    status TEXT NOT NULL DEFAULT 'yangi', note TEXT,
    source TEXT, found_at INTEGER NOT NULL, checked_at INTEGER, next_check INTEGER NOT NULL DEFAULT 0,
    fails INTEGER NOT NULL DEFAULT 0, err TEXT, closed INTEGER NOT NULL DEFAULT 0, recs_at INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS ch_next ON channels(next_check)`,
  `CREATE INDEX IF NOT EXISTS ch_region ON channels(is_job, region)`,
  `CREATE TABLE IF NOT EXISTS subs_hist (username TEXT NOT NULL, day INTEGER NOT NULL, subs INTEGER, PRIMARY KEY (username, day))`,
  `CREATE TABLE IF NOT EXISTS post_keys (k TEXT NOT NULL, username TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (k, username))`,
  `CREATE INDEX IF NOT EXISTS pk_user ON post_keys(username)`,
  `CREATE TABLE IF NOT EXISTS keywords (q TEXT PRIMARY KEY, kind TEXT NOT NULL, last_run INTEGER NOT NULL DEFAULT 0, found INTEGER NOT NULL DEFAULT 0, runs INTEGER NOT NULL DEFAULT 0, custom INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS addlists (slug TEXT PRIMARY KEY, found_at INTEGER NOT NULL, done_at INTEGER NOT NULL DEFAULT 0, found INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS refs (username TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'pending', at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS refs_kind ON refs(kind)`,
  `CREATE TABLE IF NOT EXISTS fsm (chat_id INTEGER PRIMARY KEY, data TEXT NOT NULL, at INTEGER NOT NULL)`,
  // odam qo'shish / reklama xizmatlarining narxlari (har post va narx turi bo'yicha bitta qator)
  `CREATE TABLE IF NOT EXISTS offers (id TEXT PRIMARY KEY, username TEXT NOT NULL, post_id INTEGER, kind TEXT NOT NULL,
    method TEXT, audience TEXT, price REAL, prev_price REAL, tiers TEXT, min_qty INTEGER, speed TEXT, reach INTEGER,
    conditions TEXT, warnings TEXT, contacts TEXT, post_date INTEGER, first_seen INTEGER, last_seen INTEGER, changed_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS offers_user ON offers(username)`,
  `CREATE INDEX IF NOT EXISTS offers_kind ON offers(kind, price)`,
  // kino va boshqa botlar: tavsifida (t.me/<bot> sahifasi) ko'pincha egasining kanali yoki reklama admini bo'ladi
  `CREATE TABLE IF NOT EXISTS bots (username TEXT PRIMARY KEY, title TEXT, about TEXT, source TEXT, found_at INTEGER NOT NULL,
    checked_at INTEGER, refs INTEGER, err TEXT, full_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS bots_checked ON bots(checked_at)`,
  // o'z kanallarimiz (@tezz_ishbot yuboradi) va kunlik obunachilari
  `CREATE TABLE IF NOT EXISTS own (username TEXT PRIMARY KEY, title TEXT, subs INTEGER, at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS own_subs (username TEXT NOT NULL, day TEXT NOT NULL, subs INTEGER, PRIMARY KEY (username, day))`,
  // odam qo'shish xizmatiga sinov buyurtma: 7 kun kuzatiladi
  `CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY AUTOINCREMENT, svc TEXT NOT NULL, target TEXT NOT NULL, qty INTEGER, paid REAL,
    at INTEGER NOT NULL, base INTEGER, cur INTEGER, peak INTEGER, checked_at INTEGER NOT NULL DEFAULT 0, done_at INTEGER, verdict TEXT, note TEXT)`,
  `CREATE INDEX IF NOT EXISTS orders_open ON orders(done_at, checked_at)`,
  // kunlik D1 o'qishlari (o'zimiz sanaymiz)
  `CREATE TABLE IF NOT EXISTS usage (day TEXT PRIMARY KEY, reads INTEGER NOT NULL DEFAULT 0)`,
];

export const DEFAULTS = {
  admin_id: null,
  claim_code: null,
  export_key: null,
  sheet_url: null,
  paused: false,
  measure_batch: 3,       // har 30 soniyada nechta kanal o'lchanadi
  recheck_hours: 24,      // ish kanallari qayta o'lchanishi
  mt_interval_sec: 60,    // Telegram qidiruvi so'rovlari orasidagi vaqt (FLOOD_WAIT bo'lsa o'zi kutadi)
  mt_skip_until: 0,
  mt_session: null, mt_api_id: null, mt_api_hash: null, mt_phone: null, mt_me: null,
  mt_last: null, mt_error: null,
  usd_rate: 12800,         // $ narxlarni so'mga o'girish
  svc_hashtags: ["odamqoshish", "odam_qoshish", "obunachi", "jonliobunachi", "majburiyobuna", "kinobot", "reklama", "реклама"],
  hashtags: ["vakansiya", "vakansiyalar", "ish", "ishbor", "ish_bor", "ishelonlari", "rabota", "работа", "вакансия", "вакансии", "ishchi_kerak", "xodim_kerak"],
};

// Scheduler (Durable Object) ichida sozlamalar qisqa muddat xotirada saqlanadi.
const CACHE = { settings: null, at: 0 };

export class DB {
  /** cacheMs > 0 — sozlamalar shu muddat jarayon xotirasida saqlanadi (faqat Scheduler uchun). */
  constructor(d1, { cacheMs = 0 } = {}) {
    this.d1 = d1;
    this.settings = null;
    this.cacheMs = cacheMs;
    this.reads = 0;
  }

  count(r) {
    this.reads += Number(r?.meta?.rows_read) || 0;
    return r;
  }
  async all(sql, ...p) { return this.count(await this.d1.prepare(sql).bind(...p).all()).results || []; }
  async one(sql, ...p) { return this.count(await this.d1.prepare(sql).bind(...p).all()).results?.[0] ?? null; }
  async run(sql, ...p) { return this.count(await this.d1.prepare(sql).bind(...p).run()); }
  async batch(stmts) {
    for (let i = 0; i < stmts.length; i += 50) {
      const part = stmts.slice(i, i + 50);
      if (part.length) for (const r of (await this.d1.batch(part.map(([sql, ...p]) => this.d1.prepare(sql).bind(...p)))) || []) this.count(r);
    }
  }

  /** Shu ishga tushishdagi o'qishlarni kunlik hisobga qo'shadi; bugungi jami sonni qaytaradi. */
  async flushUsage() {
    const n = this.reads;
    if (!n) return null;
    this.reads = 0;
    const r = await this.d1.prepare("INSERT INTO usage(day, reads) VALUES(?, ?) ON CONFLICT(day) DO UPDATE SET reads=reads+excluded.reads RETURNING reads")
      .bind(utcDay(), n).all();
    return Number(r.results?.[0]?.reads) || null;
  }

  async migrate() {
    await this.d1.batch(SCHEMA.map((s) => this.d1.prepare(s)));
    for (const sql of ["ALTER TABLE channels ADD COLUMN status_at INTEGER", "ALTER TABLE channels ADD COLUMN in_source INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE channels ADD COLUMN is_svc INTEGER NOT NULL DEFAULT 0", "ALTER TABLE channels ADD COLUMN svc_status TEXT NOT NULL DEFAULT 'yangi'",
      "ALTER TABLE channels ADD COLUMN svc_status_at INTEGER", "ALTER TABLE refs ADD COLUMN src TEXT",
      "ALTER TABLE bots ADD COLUMN full_at INTEGER", "ALTER TABLE channels ADD COLUMN is_kino INTEGER NOT NULL DEFAULT 0",
      // D1 bepul limiti (kuniga 5 mln o'qilgan qator) uchun: tez-tez ishlaydigan so'rovlar butun jadvalni o'qimasin
      "CREATE INDEX IF NOT EXISTS kw_run ON keywords(last_run)",
      "CREATE INDEX IF NOT EXISTS ch_svc ON channels(is_svc)",
      "CREATE INDEX IF NOT EXISTS ch_insrc ON channels(in_source)",
      "CREATE INDEX IF NOT EXISTS ch_recs_ks ON channels(recs_at) WHERE (is_kino=1 OR is_svc=1) AND closed=0",
      "CREATE INDEX IF NOT EXISTS ch_recs_job ON channels(recs_at) WHERE is_job=1 AND region IS NOT NULL AND region<>'noma' AND closed=0",
      "CREATE INDEX IF NOT EXISTS refs_pending ON refs(kind, at)",
      "ALTER TABLE own ADD COLUMN region TEXT",
      "CREATE INDEX IF NOT EXISTS subs_day ON subs_hist(day)",
      "CREATE INDEX IF NOT EXISTS ch_status ON channels(status)"]) {
      try { await this.d1.prepare(sql).run(); } catch { /* ustun allaqachon bor */ }
    }
  }

  async load() {
    if (this.settings) return;
    if (this.cacheMs && CACHE.settings && Date.now() - CACHE.at < this.cacheMs) {
      this.settings = CACHE.settings;
      return;
    }
    const rows = await this.all("SELECT key, value FROM settings");
    this.settings = {};
    for (const r of rows) {
      try { this.settings[r.key] = JSON.parse(r.value); } catch { /* buzilgan qiymat */ }
    }
    if (this.cacheMs) Object.assign(CACHE, { settings: this.settings, at: Date.now() });
  }
  get(key) { return key in (this.settings || {}) ? this.settings[key] : DEFAULTS[key]; }
  async set(key, value) {
    (this.settings ||= {})[key] = value;
    await this.run("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", key, JSON.stringify(value));
  }

  /** Yangi nomzod kanallar (bor bo'lsa — o'zgarmaydi). Qo'shilganlar sonini qaytaradi. */
  async addCandidates(usernames, source) {
    const list = [...new Set(usernames.map((u) => String(u || "").toLowerCase().replace(/^@/, "")).filter((u) => /^[a-z]\w{3,31}$/.test(u)))];
    if (!list.length) return 0;
    let added = 0;
    for (let i = 0; i < list.length; i += 50) {
      const part = list.slice(i, i + 50);
      const res = await this.d1.batch(part.map((u) => this.d1.prepare(
        "INSERT OR IGNORE INTO channels(username, source, found_at, next_check) VALUES(?, ?, ?, 0)").bind(u, source, now())));
      for (const r of res) { added += r.meta?.changes || 0; this.count(r); }
    }
    return added;
  }

  /** Postlarda tilga olingan nomlar: kanalmi yoki odammi — keyin bot orqali tekshiriladi. */
  async addRefs(usernames, src = null) {
    const list = [...new Set(usernames.map((u) => String(u || "").toLowerCase()).filter((u) => /^[a-z]\w{3,31}$/.test(u)))];
    if (!list.length) return;
    await this.batch(list.map((u) => ["INSERT OR IGNORE INTO refs(username, at, src) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM channels WHERE username=?)", u, now(), src, u]));
  }

  /** Yangi botlar (bor bo'lsa — o'zgarmaydi). Qo'shilganlar soni. */
  async addBots(usernames, source) {
    const list = [...new Set(usernames.map((u) => String(u || "").toLowerCase().replace(/^@/, "")).filter((u) => /^[a-z]\w{3,31}$/.test(u) && u.endsWith("bot")))];
    if (!list.length) return 0;
    let added = 0;
    for (let i = 0; i < list.length; i += 50) {
      const res = await this.d1.batch(list.slice(i, i + 50).map((u) => this.d1.prepare("INSERT OR IGNORE INTO bots(username, source, found_at) VALUES(?, ?, ?)").bind(u, source, now())));
      for (const r of res) added += r.meta?.changes || 0;
    }
    return added;
  }

  async addAddlists(slugs) {
    if (!slugs.length) return;
    await this.batch(slugs.map((s) => ["INSERT OR IGNORE INTO addlists(slug, found_at) VALUES(?, ?)", s, now()]));
  }

  // ------------------------------------------------------------- holat (FSM)
  async state(chatId) {
    const r = await this.one("SELECT data FROM fsm WHERE chat_id=?", chatId);
    return r ? JSON.parse(r.data) : null;
  }
  async setState(chatId, data) {
    if (!data) return this.run("DELETE FROM fsm WHERE chat_id=?", chatId);
    return this.run("INSERT INTO fsm(chat_id, data, at) VALUES(?, ?, ?) ON CONFLICT(chat_id) DO UPDATE SET data=excluded.data, at=excluded.at",
      chatId, JSON.stringify(data), now());
  }
}
