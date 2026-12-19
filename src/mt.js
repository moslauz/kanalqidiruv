// Telegram profil (MTProto, GramJS) orqali kanal qidirish. Cloudflare'da WebSocket orqali ishlaydi.
// Profil botda ulanadi: api id → api hash → telefon → kod → (ikki bosqichli parol).

const OP_TIMEOUT = 25_000;

export class MTError extends Error {
  constructor(msg, { code = "", wait = 0, fatal = false } = {}) {
    super(msg);
    this.code = code;   // Telegram xato nomi (FLOOD_WAIT, PHONE_CODE_INVALID ...)
    this.wait = wait;   // necha soniya kutish kerak
    this.fatal = fatal; // sessiya bekor qilingan — qayta ulash kerak
  }
}

const FATAL = /AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED|AUTH_KEY_DUPLICATED/;

/** GramJS xatosini tushunarli ko'rinishga keltiradi. */
export function wrapError(e) {
  if (e instanceof MTError) return e;
  const code = String(e?.errorMessage || e?.message || e || "");
  const wait = Number(e?.seconds) || Number(/FLOOD_(?:PREMIUM_)?WAIT_(\d+)/.exec(code)?.[1]) || 0;
  if (wait) return new MTError(`Telegram cheklovi: ${wait} soniya kutish kerak`, { code: "FLOOD_WAIT", wait });
  const known = {
    PHONE_CODE_INVALID: "Kod noto'g'ri. Qaytadan yuboring.",
    PHONE_CODE_EXPIRED: "Kod eskirdi. «🔑 Profilni ulash» ni qaytadan bosing.",
    PHONE_NUMBER_INVALID: "Telefon raqami noto'g'ri.",
    PHONE_NUMBER_BANNED: "Bu raqam Telegram'da bloklangan.",
    API_ID_INVALID: "api id yoki api hash noto'g'ri.",
    PASSWORD_HASH_INVALID: "Ikki bosqichli parol noto'g'ri.",
    SESSION_PASSWORD_NEEDED: "Ikki bosqichli parol kerak.",
  };
  for (const [k, msg] of Object.entries(known)) if (code.includes(k)) return new MTError(msg, { code: k });
  if (FATAL.test(code)) return new MTError("Profil sessiyasi bekor qilingan — profilni qayta ulang.", { code, fatal: true });
  return new MTError(code.slice(0, 200) || "noma'lum xato", { code });
}

function withTimeout(p, ms = OP_TIMEOUT) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new MTError("Telegram javob bermadi (vaqt tugadi)")), ms); })])
    .finally(() => clearTimeout(t));
}

/** Telegram chat obyektidan kanal ma'lumoti (faqat ochiq kanallar). */
export function channelOf(c) {
  if (!c || c.className !== "Channel" || !c.broadcast) return null;
  const username = c.username || c.usernames?.find((x) => x.active)?.username;
  if (!username) return null;
  return { username: username.toLowerCase(), title: c.title || "", subs: c.participantsCount ?? null };
}

export class MT {
  /** lib — GramJS modullari (testlarda soxtasi beriladi). */
  constructor(db, lib = null) {
    this.db = db;
    this.lib = lib;
  }

  async load() {
    if (!this.lib) {
      const [tg, sessions, password] = await Promise.all([import("telegram"), import("telegram/sessions"), import("telegram/Password")]);
      this.lib = { TelegramClient: tg.TelegramClient, Api: tg.Api, StringSession: sessions.StringSession, computeCheck: password.computeCheck };
    }
    return this.lib;
  }

  get ready() { return !!this.db.get("mt_session"); }

  async connect(session, apiId, apiHash) {
    const { TelegramClient, StringSession } = await this.load();
    const client = new TelegramClient(new StringSession(session || ""), Number(apiId), String(apiHash), {
      useWSS: true, connectionRetries: 2, autoReconnect: false,
      deviceModel: "Kanal qidiruv", systemVersion: "Cloudflare", appVersion: "1.0", langCode: "uz", systemLangCode: "uz",
    });
    try { client.setLogLevel("none"); } catch { /* */ }
    await withTimeout(client.connect());
    return client;
  }

  async close(client) {
    try { await withTimeout(client.destroy(), 5000); } catch { /* */ }
  }

  /** Saqlangan profil bilan amal bajaradi. */
  async run(fn) {
    if (!this.ready) throw new MTError("Profil ulanmagan");
    const { Api } = await this.load();
    let client;
    try {
      client = await this.connect(this.db.get("mt_session"), this.db.get("mt_api_id"), this.db.get("mt_api_hash"));
      return await withTimeout(fn(client, Api));
    } catch (e) {
      throw wrapError(e);
    } finally {
      if (client) await this.close(client);
    }
  }

  // ------------------------------------------------------------------ ulash
  async sendCode(apiId, apiHash, phone) {
    let client;
    try {
      client = await this.connect("", apiId, apiHash);
      const r = await withTimeout(client.sendCode({ apiId: Number(apiId), apiHash: String(apiHash) }, phone));
      await this.db.set("mt_login", { apiId: Number(apiId), apiHash: String(apiHash), phone, hash: r.phoneCodeHash, session: client.session.save() });
      return r;
    } catch (e) {
      throw wrapError(e);
    } finally {
      if (client) await this.close(client);
    }
  }

  async finish(client, login) {
    const me = await withTimeout(client.getMe());
    await this.db.set("mt_session", client.session.save());
    await this.db.set("mt_api_id", login.apiId);
    await this.db.set("mt_api_hash", login.apiHash);
    await this.db.set("mt_phone", login.phone);
    await this.db.set("mt_me", { id: String(me.id), username: me.username || null, name: [me.firstName, me.lastName].filter(Boolean).join(" ") });
    await this.db.set("mt_login", null);
    await this.db.set("mt_error", null);
    await this.db.set("mt_skip_until", 0);
    return this.db.get("mt_me");
  }

  /** Kodni tekshiradi. Natija: {me} yoki {password: true}. */
  async signIn(code) {
    const login = this.db.get("mt_login");
    if (!login) throw new MTError("Ulash jarayoni topilmadi — «🔑 Profilni ulash» ni qaytadan bosing.");
    const { Api } = await this.load();
    let client;
    try {
      client = await this.connect(login.session, login.apiId, login.apiHash);
      try {
        await withTimeout(client.invoke(new Api.auth.SignIn({ phoneNumber: login.phone, phoneCodeHash: login.hash, phoneCode: code })));
      } catch (e) {
        if (String(e?.errorMessage || e?.message).includes("SESSION_PASSWORD_NEEDED")) {
          await this.db.set("mt_login", { ...login, session: client.session.save(), needPassword: true });
          return { password: true };
        }
        throw e;
      }
      return { me: await this.finish(client, login) };
    } catch (e) {
      throw wrapError(e);
    } finally {
      if (client) await this.close(client);
    }
  }

  async checkPassword(password) {
    const login = this.db.get("mt_login");
    if (!login?.needPassword) throw new MTError("Ulash jarayoni topilmadi — «🔑 Profilni ulash» ni qaytadan bosing.");
    const { Api, computeCheck } = await this.load();
    let client;
    try {
      client = await this.connect(login.session, login.apiId, login.apiHash);
      const pwd = await withTimeout(client.invoke(new Api.account.GetPassword()));
      const check = await computeCheck(pwd, password);
      await withTimeout(client.invoke(new Api.auth.CheckPassword({ password: check })));
      return { me: await this.finish(client, login) };
    } catch (e) {
      throw wrapError(e);
    } finally {
      if (client) await this.close(client);
    }
  }

  async logout() {
    if (this.ready) {
      try { await this.run((c, Api) => c.invoke(new Api.auth.LogOut())); } catch { /* sessiya allaqachon bekor */ }
    }
    for (const k of ["mt_session", "mt_api_id", "mt_api_hash", "mt_phone", "mt_me", "mt_login"]) await this.db.set(k, null);
  }

  // ------------------------------------------------------------------ qidiruv
  /** Kanal nomi/username bo'yicha global qidiruv. */
  search(q) {
    return this.run(async (c, Api) => {
      const r = await c.invoke(new Api.contacts.Search({ q, limit: 100 }));
      const out = (r.chats || []).map(channelOf).filter(Boolean);
      // topilgan botlar (masalan, kino botlar) — tavsifidagi kanallar keyin tekshiriladi
      out.bots = (r.users || []).filter((u) => u.bot && u.username).map((u) => u.username.toLowerCase());
      return out;
    });
  }

  /** Botning to'liq tavsifi (ilovada ko'rinadigan "about" va "What can this bot do?"). */
  botInfo(username) {
    return this.run(async (c, Api) => {
      const r = await c.invoke(new Api.users.GetFullUser({ id: username }));
      const f = r.fullUser || {};
      return { about: f.about || "", description: f.botInfo?.description || "" };
    });
  }

  /** Telegram'ning "o'xshash kanallar" tavsiyalari. */
  recommendations(username) {
    return this.run(async (c, Api) => {
      const r = await c.invoke(new Api.channels.GetChannelRecommendations({ channel: username }));
      return (r.chats || []).map(channelOf).filter(Boolean);
    });
  }

  /** t.me/addlist/<slug> papkasidagi kanallar. */
  chatlist(slug) {
    return this.run(async (c, Api) => {
      const r = await c.invoke(new Api.chatlists.CheckChatlistInvite({ slug }));
      return (r.chats || []).map(channelOf).filter(Boolean);
    });
  }

  /** Ochiq kanallardagi heshteg bo'yicha postlar — ularni chiqargan kanallar. */
  hashtag(tag) {
    return this.run(async (c, Api) => {
      const r = await c.invoke(new Api.channels.SearchPosts({ hashtag: tag, offsetRate: 0, offsetPeer: new Api.InputPeerEmpty(), offsetId: 0, limit: 100 }));
      return (r.chats || []).map(channelOf).filter(Boolean);
    });
  }
}
