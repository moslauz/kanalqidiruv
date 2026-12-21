// Baza limiti nazorati: o'qishlarni sanash va tejamkor rejim.
import assert from "node:assert/strict";
import test from "node:test";
import { makeApp, step } from "../src/app.js";
import { utcDay } from "../src/usage.js";
import { FakeTelegram, FakeTme, makeEnv, makeFetch } from "./helpers.js";

test("kanal qidiruv: o'qishlar sanaladi, 80% dan keyin tejamkor rejim", async () => {
  const env = makeEnv();
  const tg = new FakeTelegram();
  const fetchImpl = makeFetch(new FakeTme(), tg);
  const mk = async (reads) => { const a = await makeApp(env, { fetchImpl }); a.usage = { day: utcDay(), reads }; return a; };
  let a = await mk(0);
  await step(a, 1);
  await a.db.all("SELECT key FROM settings");
  assert.ok(a.db.reads > 0);
  const total = await a.db.flushUsage();
  assert.ok(total > 0);
  await a.db.set("admin_id", 555);
  await a.db.set("db_budget", 1000);

  let r = await step(await mk(100), 2);
  assert.equal(r.lvl, undefined);
  assert.ok("discover" in r);
  r = await step(await mk(850), 3);
  assert.equal(r.lvl, 2);
  assert.ok(!("discover" in r) && !("bots" in r) && !("sheet" in r));
  r = await step(await mk(850), 20);
  assert.ok("sheet" in r, "jadval 10 daqiqada bir baribir yangilanadi");
  const warns = tg.calls.filter((c) => c.method === "sendMessage" && /tejamkor/i.test(c.body?.text || ""));
  assert.equal(warns.length, 1);
});
