#!/usr/bin/env node
/* Verify deeper.mp4 using only what is inside that file:
     - box order ftyp -> free (HTML) -> moov -> mdat, charset within
       the first 1024 bytes, no comment terminator after the HTML's
       unterminated comment opener, no outside reference, CSP put
       into the head by the script
     - replaying the embedded play.json on the embedded X68000 gives
       pictures and audio whose SHA-256 match the ones recorded in
       the page (the pictures/audio the video was encoded from)
     - checkpoint snapshots equal the straight-run snapshots, and
       seeking (checkpoint + fast-forward) lands on the same state
       as playing straight through
     - taking over at three different times: with a key held the
       result differs from no key, and no recorded key stays held
   Usage: node tools/verify_embedded.mjs [deeper.mp4] [--quick]
   --quick skips the full replay. Exit 0 only if all pass. */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { bootFromParts, fbOf, snapshotOf, restore, makeInput,
         validatePlay, sha256, KEYMAP } from "./core.mjs";

const path = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "deeper.mp4";
const quick = process.argv.includes("--quick");
const buf = readFileSync(path);
const checks = {};
const fail = m => { console.log(JSON.stringify({ file: path, bytes: buf.length,
  sha256: sha256(buf), checks, error: m }, null, 1)); process.exit(1); };

/* ---- boxes ---- */
const boxes = [];
for (let pos = 0; pos + 8 <= buf.length;) {
  let size = buf.readUInt32BE(pos);
  const typ = buf.toString("ascii", pos + 4, pos + 8);
  if (size === 1) size = Number(buf.readBigUInt64BE(pos + 8));
  if (size === 0) size = buf.length - pos;
  if (size < 8 || pos + size > buf.length) fail(`bad box ${typ} at ${pos}`);
  boxes.push({ typ, pos, size });
  pos += size;
  if (pos === buf.length) break;
}
const types = boxes.map(b => b.typ).join(",");
if (!types.startsWith("ftyp,free,moov,") || !types.includes("mdat"))
  fail("box order " + types);
if (boxes.findIndex(b => b.typ === "moov") > boxes.findIndex(b => b.typ === "mdat"))
  fail("moov after mdat");
checks.boxes = types + " (" + boxes.map(b => b.size).join(", ") + ")";
const free = boxes[1];
const html = buf.subarray(free.pos + 8, free.pos + free.size).toString("utf8");
const charsetAt = buf.indexOf('<meta charset="utf-8">');
if (charsetAt < 0 || charsetAt >= 1024) fail("charset at " + charsetAt);
checks.charset = `meta charset at byte ${charsetAt} (< 1024)`;
if (!html.endsWith("<!--\n")) fail("HTML does not end with comment opener");
const commentAt = free.pos + 8 + Buffer.byteLength(html) - 5;
for (let i = commentAt + 5; i < buf.length - 2; i++)
  if (buf[i] === 0x2d && buf[i + 1] === 0x2d &&
      (buf[i + 2] === 0x3e || (buf[i + 2] === 0x21 && buf[i + 3] === 0x3e)))
    fail("comment terminator in tail at " + i);
checks.comment = `no --> or --!> in the ${buf.length - commentAt - 5} tail bytes after the comment opener`;
if (/https?:\/\/|fetch\s*\(|WebSocket|XMLHttpRequest/.test(html))
  fail("outside reference in page");
if (html.includes('<meta http-equiv="Content-Security-Policy"'))
  fail("CSP meta element in body (ignored by browsers)");
checks.page = "no outside address/reference";

/* ---- run the page script with a stub document (CSP check + payloads) ---- */
const s0 = html.indexOf("<script>") + 8, s1 = html.lastIndexOf("</scr" + "ipt>");
const script = html.slice(s0, s1);
const sandbox = { console, TextEncoder, TextDecoder, Blob, URL, setTimeout,
  DecompressionStream, CompressionStream,
  document: { currentScript: { textContent: script },
              createElement: () => ({}),
              head: { appended: [], append(el) { this.appended.push(el); } },
              getElementById: () => null, body: { childNodes: [] } },
  navigator: {}, window: {} };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(script, sandbox);
const page = sandbox.__x68mp4;
if (!page) fail("page did not expose __x68mp4");
const appended = sandbox.document.head.appended;
if (appended.length !== 1 || !String(appended[0].content).includes("connect-src 'none'"))
  fail("CSP not put into head exactly once with connect-src 'none'");
checks.csp = "script puts CSP with connect-src 'none' into document.head (run in Node with a stub document)";

const unz = b => inflateSync(Buffer.from(b));
const parts = page.parseContainer(unz(page.b85decode(page.STATIC_B85)));
const state = unz(page.b85decode(page.STATE_B85));
const play = validatePlay(JSON.parse(unz(page.b85decode(page.PLAY_B85)).toString("utf8")));
if (play.frames !== page.FRAMES) fail("play frames != page FRAMES");
checks.play = `${play.frames} frames, ${play.events.length} events, provisional=${!!play.provisional}`;

/* checkpoints: rebuild snapshots from the XOR-delta container */
const cpData = page.parseCheckpoints(page.b85decode(page.CHECKPOINTS_B85));
const checkpoints = new Map();
{
  let prev = null;
  for (const c of cpData) {
    const delta = unz(c.data);
    const snap = Buffer.alloc(delta.length);
    for (let i = 0; i < delta.length; i++)
      snap[i] = delta[i] ^ (prev && i < prev.length ? prev[i] : 0);
    checkpoints.set(c.frame, snap);
    prev = snap;
  }
}
checks.checkpoints = `at frames ${[...checkpoints.keys()].join(", ")}`;

/* first picture: the title picture (snapshot + 166 frames, no input),
   not the black frame 0 */
{
  const x = await bootFromParts(parts.wasm, parts, state);
  for (let i = 0; i < 166; i++) x.run_frame();
  const fb = fbOf(x);
  const png = Buffer.from(page.b85decode(page.FIRST_B85));
  if (png.subarray(1, 4).toString() !== "PNG") fail("first picture is not PNG");
  /* decode the PNG's IDAT (filter 0 rows, as our builder writes) */
  let pos = 8; const idat = [];
  while (pos < png.length) {
    const len = png.readUInt32BE(pos), typ = png.toString("ascii", pos + 4, pos + 8);
    if (typ === "IDAT") idat.push(png.subarray(pos + 8, pos + 8 + len));
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = fb.w * 4;
  for (let y = 0; y < fb.h; y++) {
    if (raw[y * (stride + 1)] !== 0) fail("first PNG row filter not 0");
    if (!raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
          .equals(fb.rgba.subarray(y * stride, (y + 1) * stride)))
      fail("first picture differs from the title picture at row " + y);
  }
  checks.firstFrame = "page's first picture is pixel-identical to the title picture (snapshot + 166 frames, no input), not black";
}

if (!quick) {
  /* ---- full replay: pictures + audio hashes, checkpoint equality ---- */
  const x = await bootFromParts(parts.wasm, parts, state);
  const input = makeInput(play);
  const frameHash = createHash("sha256"), pcmHash = createHash("sha256");
  let peakRaw = 0, clipped = 0;
  const seekTargets = [3333, play.frames - 1];
  const straightSnaps = new Map();
  for (let f = 0; f < play.frames; f++) {
    if (checkpoints.has(f)) {
      const snap = snapshotOf(x);
      if (!snap.equals(checkpoints.get(f)))
        fail(`checkpoint at frame ${f} differs from straight run`);
    }
    if (seekTargets.includes(f)) straightSnaps.set(f, snapshotOf(x));
    input.apply(x, f);
    x.run_frame();
    frameHash.update(fbOf(x).rgba);
    const len = x.audio_len();
    const raw = new Int16Array(x.memory.buffer, x.audio_ptr(), len);
    const scaled = new Int16Array(len);
    for (let j = 0; j < len; j++) {
      if (Math.abs(raw[j]) > peakRaw) peakRaw = Math.abs(raw[j]);
      const v = raw[j] * page.VOLUME;
      if (v > 32767 || v < -32768) clipped++;
      scaled[j] = Math.max(-32768, Math.min(32767, v));
    }
    pcmHash.update(Buffer.from(scaled.buffer));
  }
  const fh = frameHash.digest("hex"), ph = pcmHash.digest("hex");
  if (fh !== page.FRAMES_SHA256) fail("frames hash " + fh);
  if (ph !== page.PCM_SHA256) fail("pcm hash " + ph);
  checks.replay = `${play.frames} frames: pictures SHA-256 ${fh} and audio ` +
    `(x${page.VOLUME}, peak raw ${peakRaw}, clipped ${clipped}) SHA-256 ${ph} ` +
    `match the page's records, first to last`;
  checks.checkpointEquality = "every checkpoint snapshot is byte-identical to the straight-run snapshot at that frame";

  /* ---- seeking: checkpoint + fast-forward == straight ----
     Snapshot bytes are not compared directly: the snapshot also holds
     host-side counters (bus/IO statistics) that legitimately differ
     after a restore. Instead both machines run on for 600 frames with
     the recorded input and every picture and audio sample must match. */
  async function seededInput(cp) {
    const inp = makeInput(play);
    const held = { keys: new Set(), joy: new Set() };
    for (const e of play.events) {
      if (e.f >= cp) break;
      if (e.k !== undefined) {
        const code = KEYMAP[e.k];
        if (code !== undefined) { if (e.d) held.keys.add(code); else held.keys.delete(code); }
        const bit = page.JOYMAP[e.k];
        if (bit) { if (e.d) held.joy.add("k:" + bit); else held.joy.delete("k:" + bit); }
      } else if (e.j !== undefined) {
        if (e.d) held.joy.add("j:" + e.j); else held.joy.delete("j:" + e.j);
      }
    }
    for (const k of held.keys) inp.heldKeys.add(k);
    for (const j of held.joy) inp.heldJoy.add(j);
    return inp;
  }
  async function runFrom(snap, fromFrame, toFrame, inp) {
    const y = await bootFromParts(parts.wasm, parts, snap);
    let bits = 0; for (const id of inp.heldJoy) bits |= Number(id.split(":")[1]);
    y.joy(bits);
    for (let f = fromFrame; f < toFrame; f++) { inp.apply(y, f); y.run_frame(); }
    return y;
  }
  function continueHash(y, fromFrame, frames, inp) {
    const h = createHash("sha256");
    for (let i = 0; i < frames; i++) {
      if (inp) inp.apply(y, fromFrame + i);
      y.run_frame();
      h.update(fbOf(y).rgba);
      const len = y.audio_len();
      h.update(Buffer.from(new Int16Array(y.memory.buffer, y.audio_ptr(), len).slice().buffer));
    }
    return h.digest("hex");
  }
  for (const target of seekTargets) {
    let cp = 0;
    for (const f of checkpoints.keys()) if (f <= target) cp = f;
    const straight = await runFrom(state, 0, target, makeInput(play));
    const seeked = await runFrom(checkpoints.get(cp), cp, target, await seededInput(cp));
    if (!fbOf(straight).rgba.equals(fbOf(seeked).rgba))
      fail(`seek to ${target} picture differs from straight run`);
    const h1 = continueHash(straight, target, 600, await seededInput(target));
    /* seededInput(target) tracks held state; events from target on are
       applied by continueHash, but its tracker must start at target */
    const inp2 = await seededInput(target);
    const h2 = continueHash(seeked, target, 600, inp2);
    if (h1 !== h2) fail(`seek to ${target} (from checkpoint ${cp}) diverges in the next 600 frames`);
  }
  checks.seek = `seeking to ${seekTargets.join(" and ")} via checkpoint + fast-forward gives the identical picture, and the next 600 frames of picture and audio match playing straight through (snapshot host counters differ after a restore and are not compared)`;

  /* ---- takeover at three times ---- */
  for (const at of [900, 2700, 4500]) {
    const results = [];
    for (const withKey of [false, true]) {
      let cp = 0;
      for (const f of checkpoints.keys()) if (f <= at) cp = f;
      const y = await bootFromParts(parts.wasm, parts, checkpoints.get(cp));
      const inp = makeInput(play);
      const held = { keys: new Set(), joy: new Set() };
      for (const e of play.events) {
        if (e.f >= cp) break;
        if (e.k !== undefined) {
          const code = KEYMAP[e.k];
          if (code !== undefined) { if (e.d) held.keys.add(code); else held.keys.delete(code); }
          const bit = page.JOYMAP[e.k];
          if (bit) { if (e.d) held.joy.add("k:" + bit); else held.joy.delete("k:" + bit); }
        } else if (e.j !== undefined) {
          if (e.d) held.joy.add("j:" + e.j); else held.joy.delete("j:" + e.j);
        }
      }
      for (const k of held.keys) inp.heldKeys.add(k);
      for (const j of held.joy) inp.heldJoy.add(j);
      for (let f = cp; f < at; f++) { inp.apply(y, f); y.run_frame(); }
      /* takeover: remember state, release everything recorded */
      const snap = snapshotOf(y);
      const heldCodes = [...inp.heldKeys];
      inp.releaseAll(y);
      if (inp.heldKeys.size || inp.heldJoy.size) fail("held keys remain after takeover");
      if (withKey) { y.key(KEYMAP.ArrowLeft, 1); y.joy(0x04); }
      for (let f = 0; f < 600; f++) y.run_frame();
      results.push(sha256(fbOf(y).rgba));
      /* again from the takeover point, no key: must match the no-key run */
      if (!withKey) {
        restore(y, snap);
        /* as the page's "again" button does: release the recorded
           keys that the restored state still holds */
        for (const code of heldCodes) y.key(code, 0);
        y.joy(0);
        for (let f = 0; f < 600; f++) y.run_frame();
        if (sha256(fbOf(y).rgba) !== results[0])
          fail(`again-from-takeover at ${at} differs`);
      }
    }
    if (results[0] === results[1]) fail(`takeover key at ${at} made no difference`);
  }
  checks.takeover = "at frames 900, 2700 and 4500: after takeover no recorded key stays held; " +
    "600 frames with Left held ends in a different state from 600 frames with no key; " +
    "restoring the takeover snapshot and running again reproduces the no-key result";
}

console.log(JSON.stringify({ file: path, bytes: buf.length,
  sha256: sha256(buf), provisional: !!play.provisional, checks }, null, 1));
