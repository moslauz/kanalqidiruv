// Yangi kanallarni topish (Telegram profil orqali): navbat bilan kalit so'z qidiruvi, o'xshash kanallar,
// papkalar (addlist) va heshteglar. Har amal orasida mt_interval_sec soniya.
import { applyBotText } from "./measure.js";
import { MTError } from "./mt.js";
import { DAY, now } from "./util.js";

const KEYWORD_REPEAT = 30 * DAY; // kalit so'z qayta qidiriladi
const RECS_REPEAT = 14 * DAY;    // o'xshash kanallar qayta so'raladi

/**
 * Keyingi amalni tanlaydi: {op, arg} yoki null.
 * Juft amallar — kino/xizmat so'zlari; toq amallar navbat bilan: ish kanallari tavsiyasi, kino kanallar tavsiyasi,
 * bot to'liq tavsifi va viloyat so'zlari (har 4-sida heshteg).
 */
export async function nextOp(db, counter) {
  const list = await db.one("SELECT slug FROM addlists WHERE done_at=0 ORDER BY found_at LIMIT 1");
  if (list) return { op: "chatlist", arg: list.slug };
  const recsOf = (where, order) => db.one(`SELECT username FROM channels WHERE ${where} AND closed=0 AND recs_at<? ORDER BY ${order} LIMIT 1`, now() - RECS_REPEAT);
  if (counter % 2 === 0) {
    // kino va xizmat so'zlari: 3 tadan 2 tasi kino (kino so'zlari ko'p), qolgani xizmat; biri tugasa — ikkinchisi
    const first = Math.floor(counter / 2) % 3 === 1 ? "xizmat" : "kino";
    const k = await db.one(`SELECT q FROM keywords WHERE kind IN ('kino','xizmat') AND last_run<? ORDER BY custom DESC, kind=? DESC, last_run, rowid LIMIT 1`,
      now() - KEYWORD_REPEAT, first);
    if (k) return { op: "search", arg: k.q };
    const ch = await recsOf("(is_kino=1 OR is_svc=1)", "is_svc DESC, lang='uz' DESC, subs DESC");
    if (ch) return { op: "recs", arg: ch.username };
  }
  const slot = counter % 8;
  if (slot === 1) {
    const ch = await recsOf("is_job=1 AND region IS NOT NULL AND region<>'noma'", "ppd DESC");
    if (ch) return { op: "recs", arg: ch.username };
  }
  if (slot === 3) {
    // kino kanallarga o'xshash kanallar — har biri o'nlab yangi kino kanal (va ularning botlari)
    const ch = await recsOf("(is_kino=1 OR is_svc=1)", "is_svc DESC, lang='uz' DESC, subs DESC");
    if (ch) return { op: "recs", arg: ch.username };
  }
  if (slot === 5) {
    // t.me sahifasida tavsifi bo'sh botlar: to'liq tavsif (ilovada ko'rinadigan) profil orqali
    const b = await db.one("SELECT username FROM bots WHERE checked_at IS NOT NULL AND full_at IS NULL AND COALESCE(refs,0)=0 ORDER BY found_at LIMIT 1");
    if (b) return { op: "botinfo", arg: b.username };
  }
  if (slot === 7 && counter % 32 === 7) {
    const tags = db.get("hashtags") || [];
    if (tags.length) return { op: "hashtag", arg: tags[Math.floor(counter / 32) % tags.length] };
  }
  if (slot === 7 && counter % 32 === 23) {
    const tags = db.get("svc_hashtags") || [];
    if (tags.length) return { op: "hashtag", arg: tags[Math.floor(counter / 32) % tags.length] };
  }
  // viloyatlar navbatma-navbat: har viloyatning 1-so'zi, keyin 2-so'zi va h.k. — bitta viloyat (yoki umumiy so'zlar) boshqalarni kutdirib qo'ymaydi
  const kw = await db.one(`SELECT q FROM (SELECT q, custom, last_run, kind, ROW_NUMBER() OVER (PARTITION BY kind ORDER BY last_run, rowid) AS rn
    FROM keywords WHERE last_run<?) ORDER BY custom DESC, rn, last_run, kind LIMIT 1`, now() - KEYWORD_REPEAT);
  if (kw) return { op: "search", arg: kw.q };
  const ch = await recsOf("is_job=1 AND region IS NOT NULL AND region<>'noma'", "ppd DESC");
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
    else if (op.op === "botinfo") {
      const info = await mt.botInfo(op.arg);
      const n = await applyBotText(db, op.arg, [info.about, info.description].filter(Boolean).join("\n"), "", { full: true });
      await markDone(db, op, 0, t);
      await db.set("mt_last", { op: op.op, arg: op.arg, at: t, found: n, added: 0 });
      return { op: op.op, arg: op.arg, refs: n };
    }
  } catch (e) {
    const err = e instanceof MTError ? e : new MTError(String(e?.message || e));
    await db.set("mt_last", { op: op.op, arg: op.arg, at: t, error: err.message });
    // shu kanal/papkaga oid xato (muddati o'tgan havola va h.k.) — profil sog', navbat davom etadi
    const itemErr = /INVITE_SLUG_(EXPIRED|INVALID)|CHATLIST|USERNAME_(INVALID|NOT_OCCUPIED)|USER_ID_INVALID|PEER_ID_INVALID|BOT_INVALID|No user has|CHANNEL_(INVALID|PRIVATE)|CHAT_ADMIN_REQUIRED|QUERY_TOO_SHORT|SEARCH_QUERY_EMPTY/.test(err.message);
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
  else if (op.op === "botinfo") await db.run("UPDATE bots SET full_at=? WHERE username=?", t, op.arg);
  else if (op.op === "chatlist") await db.run("UPDATE addlists SET done_at=?, found=? WHERE slug=?", t, added, op.arg);
}
