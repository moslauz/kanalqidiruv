// Worker: Telegram webhook (/tg), jadval uchun CSV (/csv/<varaq>), boshqaruv navbati (kanalqidiruv-ctl).
import { ensureSetup, makeApp, randomCode, step } from "./app.js";
import { handleUpdate } from "./bot.js";
import { regionCsv, summaryCsv, TAB_SLUGS } from "./export.js";
import { oauthCallback } from "./gsheets.js";
import { sourcesApi } from "./sources.js";
import { LIMIT_TEXT_ADMIN, budgetOf, isLimitErr, limitReply, utcDay } from "./usage.js";
export { Scheduler } from "./scheduler.js";

export async function webhookSecret(token) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("kanalqidiruv-webhook:" + token));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
}

async function ensureWebhook(app) {
  const url = `${app.env.PUBLIC_URL}/tg`;
  await app.bot.call("setWebhook", { url, secret_token: await webhookSecret(app.env.BOT_TOKEN), allowed_updates: ["message", "callback_query"], drop_pending_updates: false });
  await app.bot.call("setMyCommands", { commands: [{ command: "start", description: "Menyu" }, { command: "cancel", description: "Bekor qilish" }] });
  return url;
}

const sched = (env) => env.SCHED.get(env.SCHED.idFromName("main"));

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === "/tg" && req.method === "POST") {
      if (!env.BOT_TOKEN || req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== await webhookSecret(env.BOT_TOKEN)) return new Response("forbidden", { status: 403 });
      let update;
      try { update = await req.json(); } catch { return new Response("bad", { status: 400 }); }
      let app;
      try {
        app = await makeApp(env);
        await handleUpdate(app, update);
      } catch (e) {
        console.error("update", e);
        if (!app && !isLimitErr(e)) throw e;
        if (isLimitErr(e)) ctx.waitUntil(limitReply(env.BOT_TOKEN, update, LIMIT_TEXT_ADMIN));
      }
      if (app) ctx.waitUntil(app.db.flushUsage().catch(() => {}));
      ctx.waitUntil(sched(env).fetch("https://do/kick").catch(() => {}));
      return new Response("ok");
    }
    const m = /^\/csv\/([a-z_]+)$/.exec(url.pathname);
    if (m && req.method === "GET") {
      const app = await makeApp(env);
      await ensureSetup(app);
      if (url.searchParams.get("k") !== app.db.get("export_key") || !TAB_SLUGS.includes(m[1])) return new Response("not found", { status: 404 });
      const body = m[1] === "umumiy" ? await summaryCsv(app.db) : await regionCsv(app.db, m[1]);
      return new Response(body, { headers: { "content-type": "text/csv; charset=utf-8", "cache-control": "max-age=300" } });
    }
    if (url.pathname === "/api/sources" && req.method === "POST") {
      const app = await makeApp(env);
      const key = app.db.get("export_key");
      if (!key || req.headers.get("X-Key") !== key) return new Response("forbidden", { status: 403 });
      let body = {};
      try { body = await req.json(); } catch { /* bo'sh */ }
      const out = await sourcesApi(app, body);
      ctx.waitUntil(app.db.flushUsage().catch(() => {}));
      return Response.json(out);
    }
    // bizdaish ertalabki hisoboti uchun: kunlik baza o'qishlari
    if (url.pathname === "/api/usage" && req.method === "GET") {
      const app = await makeApp(env);
      const key = app.db.get("export_key");
      if (!key || req.headers.get("X-Key") !== key) return new Response("forbidden", { status: 403 });
      const day = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("day") || "") ? url.searchParams.get("day") : utcDay();
      const row = await app.db.one("SELECT reads FROM usage WHERE day=?", day);
      return Response.json({ day, reads: row ? row.reads : null, budget: budgetOf(app.db) });
    }
    if (url.pathname === "/oauth/google" && req.method === "GET") return oauthCallback(await makeApp(env), url, (p) => ctx.waitUntil(p));
    if (url.pathname === "/") return new Response("Kanal qidiruv bot ishlayapti ✅", { headers: { "content-type": "text/plain; charset=utf-8" } });
    return new Response("not found", { status: 404 });
  },

  async queue(batch, env) {
    for (const msg of batch.messages) {
      const cmd = msg.body?.cmd;
      let result;
      try {
        const app = await makeApp(env);
        if (cmd === "kick") result = await (await sched(env).fetch("https://do/kick")).text();
        else if (cmd === "run") result = await (await sched(env).fetch("https://do/run")).json();
        else if (cmd === "stop") result = await (await sched(env).fetch("https://do/stop")).text();
        else if (cmd === "setup") {
          await ensureSetup(app);
          result = { webhook: await ensureWebhook(app) };
          if (!app.db.get("admin_id") && !app.db.get("claim_code")) await app.db.set("claim_code", randomCode(8));
          result.kick = await (await sched(env).fetch("https://do/kick")).text();
        } else if (cmd === "step") result = await step(app, 1);
        else if (cmd === "set") { await app.db.set(msg.body.key, msg.body.value); result = "ok"; }
        else if (cmd === "measure") {
          const { measureChannel } = await import("./measure.js");
          await app.db.addCandidates([msg.body.username], "qo'lda");
          const row = await app.db.one("SELECT * FROM channels WHERE username=?", msg.body.username.toLowerCase());
          result = await measureChannel(app, row);
        } else result = "noma'lum buyruq";
        await app.db.set("ctl_result", { cmd, at: Date.now(), result });
      } catch (e) {
        try { const app = await makeApp(env); await app.db.set("ctl_result", { cmd, at: Date.now(), error: String(e.stack || e).slice(0, 1500) }); } catch { /* */ }
      }
      msg.ack();
    }
  },
};
