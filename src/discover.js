// Yangi kanallarni topish (Telegram profil orqali): navbat bilan kalit so'z qidiruvi, o'xshash kanallar,
// papkalar (addlist) va heshteglar. Har amal orasida mt_interval_sec soniya.
import { MTError } from "./mt.js";
import { DAY, now } from "./util.js";

const KEYWORD_REPEAT = 30 * DAY; // kalit so'z qayta qidiriladi
const RECS_REPEAT = 14 * DAY;    // o'xshash kanallar qayta so'raladi

/** Keyingi amalni tanlaydi: {op, arg} yoki null. */
export async function nextOp(db, counter) {
  const list = await db.one("SELECT slug FROM addlists WHERE done_at=0 ORDER BY found_at LIMIT 1");
  if (list) return { op: "chatlist", arg: list.slug };
  if (counter % 4 === 1) {
    const ch = await db.one("SELECT username FROM channels WHERE is_job=1 AND closed=0 AND recs_at<? ORDER BY ppd DESC LIMIT 1", now() - RECS_REPEAT);
    if (ch) return { op: "recs", arg: ch.username };
  }
  if (counter % 8 === 6) {
    // xizmat kanallariga o'xshash kanallar
    const ch = await db.one("SELECT username FROM channels WHERE is_svc=1 AND closed=0 AND recs_at<? ORDER BY subs DESC LIMIT 1", now() - RECS_REPEAT);
    if (ch) return { op: "recs", arg: ch.username };
  }
  if (counter % 12 === 7) {
    const tags = db.get("svc_hashtags") || [];
    if (tags.length) return { op: "hashtag", arg: tags[Math.floor(counter / 12) % tags.length] };
  }
  if (counter % 6 === 3) {
    const tags = db.get("hashtags") || [];
    if (tags.length) return { op: "hashtag", arg: tags[Math.floor(counter / 6) % tags.length] };
  }
  // har 3-amal: kino botlar va odam qo'shish xizmatlari so'zlari (ular ko'p, viloyatlar bilan teng navbat kutmasin)
  if (counter % 3 === 2) {
    const k = await db.one(`SELECT q FROM keywords WHERE kind IN ('kino','xizmat') AND last_run<? ORDER BY custom DESC, last_run, rowid LIMIT 1`, now() - KEYWORD_REPEAT);
    if (k) return { op: "search", arg: k.q };
  }
  // viloyatlar navbatma-navbat: har viloyatning 1-so'zi, keyin 2-so'zi va h.k. — bitta viloyat (yoki umumiy so'zlar) boshqalarni kutdirib qo'ymaydi
  const kw = await db.one(`SELECT q FROM (SELECT q, custom, last_run, kind, ROW_NUMBER() OVER (PARTITION BY kind ORDER BY last_run, rowid) AS rn
    FROM keywords WHERE last_run<?) ORDER BY custom DESC, rn, last_run, kind LIMIT 1`, now() - KEYWORD_REPEAT);
  if (kw) return { op: "search", arg: kw.q };
  const ch = await db.one("SELECT username FROM channels WHERE is_job=1 AND closed=0 AND recs_at<? ORDER BY ppd DESC LIMIT 1", now() - RECS_REPEAT);
  if (ch) return { op: "recs", arg: ch.username };
  return null;
}

const SOURCE = { search: "qidiruv", recs: "tavsiya", chatlist: "papka", hashtag: "heshteg" };

/** Bitta qidiruv amali (vaqti kelgan bo'lsa). */
export async function discoverStep(app) {
  const { db, mt } = app;
  if (!mt.ready || db.get("paused")) return { skipped: mt.ready ? "to'xtatilgan" : "profil ulanmagan" };
  const t = now();
  if (t < Number(db.get("mt_skip_until") || 0)) return { skipped: "cheklov" };
  const last = db.get("mt_last");
  if (last && t - last.at < Number(db.get("mt_interval_sec") || 150)) return { skipped: "kutish" };
  const counter = (Number(db.get("mt_ops")) || 0) + 1;
  const op = await nextOp(db, counter);
  await db.set("mt_ops", counter);
  if (!op) { await db.set("mt_last", { op: "-", at: t }); return { skipped: "ish yo'q" }; }

  let found = [];
  try {
    if (op.op === "search") found = await mt.search(op.arg);
    else if (op.op === "recs") found = await mt.recommendations(op.arg);
    else if (op.op === "chatlist") found = await mt.chatlist(op.arg);
    else if (op.op === "hashtag") found = await mt.hashtag(op.arg);
  } catch (e) {
    const err = e instanceof MTError ? e : new MTError(String(e?.message || e));
    await db.set("mt_last", { op: op.op, arg: op.arg, at: t, error: err.message });
    // shu kanal/papkaga oid xato (muddati o'tgan havola va h.k.) — profil sog', navbat davom etadi
    const itemErr = /INVITE_SLUG_(EXPIRED|INVALID)|CHATLIST|USERNAME_(INVALID|NOT_OCCUPIED)|CHANNEL_(INVALID|PRIVATE)|CHAT_ADMIN_REQUIRED|QUERY_TOO_SHORT|SEARCH_QUERY_EMPTY/.test(err.message);
    if (itemErr && !err.wait && !err.fatal) {
      await markDone(db, op, 0, t);
      return { op: op.op, arg: op.arg, error: err.message };
    }
    await db.set("mt_error", { at: t, message: err.message });
    if (err.wait) await db.set("mt_skip_until", t + err.wait + 60);
    else if (err.fatal) {
      await db.set("mt_session", null);
      await app.notify(`⚠️ Telegram profil uzildi: ${err.message}\nBotda «🔑 Profil» bo'limidan qayta ulang.`);
    } else await db.set("mt_skip_until", t + 600);
    // amal belgilanadi — bitta buzuq so'rov navbatni to'xtatib qo'ymasin
    await markDone(db, op, 0, t);
    return { op: op.op, arg: op.arg, error: err.message };
  }
  const added = await db.addCandidates(found.map((c) => c.username), SOURCE[op.op]);
  if (found.bots?.length) await db.addBots(found.bots, "qidiruv:" + op.arg);
  await markDone(db, op, added, t);
  await db.set("mt_last", { op: op.op, arg: op.arg, at: t, found: found.length, added });
  return { op: op.op, arg: op.arg, found: found.length, added };
}

async function markDone(db, op, added, t) {
  if (op.op === "search") await db.run("UPDATE keywords SET last_run=?, runs=runs+1, found=found+? WHERE q=?", t, added, op.arg);
  else if (op.op === "recs") await db.run("UPDATE channels SET recs_at=? WHERE username=?", t, op.arg);
  else if (op.op === "chatlist") await db.run("UPDATE addlists SET done_at=?, found=? WHERE slug=?", t, added, op.arg);
}
