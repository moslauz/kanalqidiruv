// Telegram Bot API mijozi.

export class TgError extends Error {
  constructor(code, description, retryAfter = 0) {
    super(description);
    this.code = code;
    this.retryAfter = retryAfter;
  }
  get forbidden() {
    return this.code === 403 || /chat not found|not enough rights|need administrator rights|bot was kicked/i.test(this.message);
  }
  get notModified() {
    return /message is not modified/i.test(this.message);
  }
}

export class Bot {
  constructor(token, fetchImpl = fetch) {
    this.token = token;
    this.fetch = (...a) => fetchImpl(...a);
    this.calls = 0; // shu ishga tushishdagi so'rovlar soni (subrequest limiti uchun)
  }

  async call(method, params = {}) {
    if (!this.token) throw new TgError(0, "BOT_TOKEN o'rnatilmagan");
    this.calls++;
    const clean = {};
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) clean[k] = v;
    let r;
    try {
      r = await this.fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(clean),
      });
    } catch (e) {
      throw new TgError(0, `Telegram bilan aloqa yo'q: ${e.message || e}`);
    }
    let data;
    try { data = await r.json(); } catch { throw new TgError(r.status, `Telegram javobi o'qilmadi (${r.status})`); }
    if (!data.ok) throw new TgError(data.error_code || r.status, data.description || "xato", data.parameters?.retry_after || 0);
    return data.result;
  }

  send(chatId, text, extra = {}) {
    return this.call("sendMessage", { chat_id: chatId, text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...extra });
  }
}

/** [[["Matn", "callback"], ...], ...] -> inline_keyboard */
export function kb(rows) {
  return {
    inline_keyboard: rows.filter((r) => r && r.length).map((row) => row.map(([text, data]) =>
      /^https?:\/\//.test(data) ? { text, url: data } : { text, callback_data: data })),
  };
}
