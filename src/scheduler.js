// Durable Object: har 30 soniyada o'zini qayta uyg'otadigan taymer (cron o'rniga — bepul tarifda cron'lar band).
import { DurableObject } from "cloudflare:workers";
import { makeApp, step } from "./app.js";
import { now } from "./util.js";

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
    const n = ((await this.ctx.storage.get("n")) || 0) + 1;
    await this.ctx.storage.put("n", n);
    let res;
    try {
      const app = await makeApp(this.env);
      res = await step(app, n);
      if (n % 10 === 0 || res.errors.length) await app.db.set("sched_status", res);
    } catch (e) {
      res = { n, at: now(), errors: [String(e.message || e)] };
    } finally {
      this.busy = 0;
    }
    return res;
  }
}
