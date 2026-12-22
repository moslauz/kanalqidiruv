// Durable Object: har 30 soniyada o'zini qayta uyg'otadigan taymer (cron o'rniga — bepul tarifda cron'lar band).
import { DurableObject } from "cloudflare:workers";
import { makeApp, step } from "./app.js";
import { now } from "./util.js";
import { LIMIT_TEXT_ADMIN, isLimitErr, nextReset, tgDirect, utcDay } from "./usage.js";

export const PERIOD_MS = 30_000;

export class Scheduler extends DurableObject {
  async ensureAlarm() {
    const a = await this.ctx.storage.getAlarm();
    if (!a || a < Date.now() - 60_000) await this.ctx.storage.setAlarm(Date.now() + 1000);
  }

  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/stop") { await this.ctx.storage.deleteAlarm(); return new Response("stopped"); }
    await this.ensureAlarm();
    if (path === "/run") return Response.json(await this.tick());
    return new Response("ok");
  }

  async alarm() {
    await this.ctx.storage.setAlarm(Date.now() + PERIOD_MS);
    await this.tick();
  }

  async tick() {
    if (this.busy && Date.now() - this.busy < 120_000) return { skipped: true };
    this.busy = Date.now();
    const st = this.ctx.storage;
    const n = ((await st.get("n")) || 0) + 1;
    await st.put("n", n);
    let res, app = null, fatal = null;
    try {
      app = await makeApp(this.env, { cacheMs: 60_000 });
      app.usage = await st.get("usage");
      res = await step(app, n);
      if (n % 10 === 0 || res.errors.length) await app.db.set("sched_status", res);
    } catch (e) {
      fatal = e;
      res = { n, at: now(), errors: [String(e.message || e)] };
    }
    try {
      // hisob 4 qadamda bir yoziladi (yozish limitini tejash), oradagilar xotirada yig'iladi
      if (app) {
        this.carry = (this.carry || 0) + app.db.reads;
        if (n % 4 === 0) {
          app.db.reads = this.carry;
          this.carry = 0;
          try {
            const total = await app.db.flushUsage();
            if (total) await st.put("usage", { day: utcDay(), reads: total });
          } catch (e) { if (isLimitErr(e)) fatal ||= e; }
        }
      }
      await this.limitGuard(app, res, fatal);
    } finally {
      this.busy = 0;
    }
    return res;
  }

  /** Baza limiti tugaganda: adminga bazasiz xabar va 00:00 UTC gacha kutish (30 daqiqada bir tekshiradi). */
  async limitGuard(app, res, fatal) {
    const st = this.ctx.storage;
    const hit = isLimitErr(fatal) || (res.errors || []).some(isLimitErr);
    const blocked = await st.get("blocked");
    if (hit) {
      if (!blocked) {
        await st.put("blocked", { at: Date.now(), until: nextReset() });
        await this.tellAdmin(LIMIT_TEXT_ADMIN);
      }
      await st.setAlarm(Math.min(nextReset(), Date.now() + 30 * 60_000));
      return;
    }
    if (blocked && app && !fatal) {
      await st.delete("blocked");
      await this.tellAdmin("✅ Kanal qidiruv: baza yana ishlayapti, odatdagi rejimga qaytdi.");
    }
    const admin = app?.db.get("admin_id");
    if (admin) await st.put("admin", admin);
  }

  async tellAdmin(text) {
    const id = await this.ctx.storage.get("admin");
    if (id) await tgDirect(this.env.BOT_TOKEN, "sendMessage", { chat_id: id, text });
  }
}
