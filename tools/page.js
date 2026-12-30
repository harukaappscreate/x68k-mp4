"use strict";
/* Page script for the MP4/HTML polyglot. This exact script text is embedded
   in the free box of deeper.mp4. No fetch, no network: everything is in
   the strings below. The X68000 inside replays the recorded play
   (play.json events); pressing a game key takes over from that instant. */
const STATIC_B85 = "__STATIC_B85__"; /* zlib(container: wasm+bios+cgrom+disk), base85 */
const STATE_B85 = "__STATE_B85__";   /* zlib(snapshot just before the title), base85 */
const PLAY_B85 = "__PLAY_B85__";     /* zlib(play.json), base85 */
const CHECKPOINTS_B85 = "__CHECKPOINTS_B85__"; /* checkpoint container, base85 */
const FIRST_B85 = "__FIRST_B85__";   /* title picture PNG, base85, shown before play */
const FRAMES = __FRAMES__;           /* frames in the recorded play, 60 fps */
const VOLUME = __VOLUME__;           /* audio multiplier, same as the video's audio */
const FRAMES_SHA256 = "__FRAMES_SHA256__"; /* pictures before video encoding */
const PCM_SHA256 = "__PCM_SHA256__";       /* audio before video encoding */
const SELF_TEXT = (typeof document !== "undefined" && document.currentScript)
  ? document.currentScript.textContent : "";

/* No connections: a browser takes this rule only from the head of a page.
   The bytes of the MP4 in front of the page are text, so everything written
   in the page is already in its body, where the rule would be ignored.
   The script puts it into the head, before it does anything else. */
if (typeof document !== "undefined" && document.head) {
  const rule = document.createElement("meta");
  rule.httpEquiv = "Content-Security-Policy";
  rule.content = "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; " +
    "img-src data: blob:; media-src blob:; connect-src 'none'; form-action 'none'";
  document.head.append(rule);
}

const FPS = 60;
const AUDIO_RATE = 44100;     /* fallback if the core has no audio_rate() export */

/* ---------- base85 over HTML-safe printable ASCII ----------
   Alphabet: printable ASCII except  " ' < > \  (so it can sit in a JS string
   in an HTML script element with no escaping and can never form a tag or a
   comment opener). 4 bytes -> 5 chars (+25%, vs base64's +33%). */
const B85 = (() => { let s = "";
  for (let c = 33; c < 127 && s.length < 85; c++)
    if (c !== 34 && c !== 39 && c !== 60 && c !== 62 && c !== 92)
      s += String.fromCharCode(c);
  return s; })();
const B85_REV = (() => { const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < 85; i++) t[B85.charCodeAt(i)] = i; return t; })();

function b85encode(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 4) {
    const n = Math.min(4, bytes.length - i);
    let v = 0;
    for (let j = 0; j < 4; j++) v = v * 256 + (j < n ? bytes[i + j] : 0);
    const chars = new Array(5);
    for (let j = 4; j >= 0; j--) { chars[j] = B85[v % 85]; v = Math.floor(v / 85); }
    out += chars.slice(0, n + 1).join("");
  }
  return out;
}
function b85decode(str) {
  const out = [];
  for (let i = 0; i < str.length; i += 5) {
    const n = Math.min(5, str.length - i);
    let v = 0;
    for (let j = 0; j < 5; j++)
      v = v * 85 + (j < n ? B85_REV[str.charCodeAt(i + j)] : 84);
    const b = [Math.floor(v / 16777216) % 256, Math.floor(v / 65536) % 256,
               Math.floor(v / 256) % 256, v % 256];
    for (let j = 0; j < n - 1; j++) out.push(b[j]);
  }
  return new Uint8Array(out);
}

/* ---------- inflate (RFC 1951), fallback for DecompressionStream ----------
   DecompressionStream('deflate') is Baseline since 2023 (Chrome/Edge 80+,
   Firefox 113+, Safari 16.4+), but older browsers and some file:// setups
   may lack it, so a self-written inflate is bundled and used on any failure.
   It only has to handle zlib streams we produced ourselves. */
const LEN_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
const LEN_EXTRA = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
const DIST_BASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
const DIST_EXTRA = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];

function inflateRaw(data, start) {
  let pos = start, bitBuf = 0, bitCnt = 0;
  const out = [];
  function bits(n) {
    while (bitCnt < n) { bitBuf |= data[pos++] << bitCnt; bitCnt += 8; }
    const v = bitBuf & ((1 << n) - 1); bitBuf >>= n; bitCnt -= n; return v;
  }
  function huffman(lengths) { /* canonical code: counts + symbols by code order */
    const counts = new Array(16).fill(0);
    for (const l of lengths) if (l) counts[l]++;
    const offs = new Array(16).fill(0);
    for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + counts[i - 1];
    const symbols = new Array(lengths.length);
    for (let s = 0; s < lengths.length; s++)
      if (lengths[s]) symbols[offs[lengths[s]]++] = s;
    return { counts, symbols };
  }
  function decode(h) {
    let code = 0, first = 0, index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const count = h.counts[len];
      if (code - first < count) return h.symbols[index + (code - first)];
      index += count; first = (first + count) << 1; code <<= 1;
    }
    throw new Error("inflate: bad code");
  }
  for (;;) {
    const last = bits(1), type = bits(2);
    if (type === 0) { /* stored */
      bitBuf = 0; bitCnt = 0;
      const len = data[pos] | (data[pos + 1] << 8); pos += 4; /* skip LEN+NLEN */
      for (let i = 0; i < len; i++) out.push(data[pos++]);
    } else {
      let lit, dist;
      if (type === 1) { /* fixed */
        const ll = new Array(288), dd = new Array(32).fill(5);
        for (let i = 0; i < 288; i++) ll[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;
        lit = huffman(ll); dist = huffman(dd);
      } else if (type === 2) { /* dynamic */
        const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
        const order = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
        const cl = new Array(19).fill(0);
        for (let i = 0; i < hclen; i++) cl[order[i]] = bits(3);
        const ch = huffman(cl);
        const lengths = new Array(hlit + hdist).fill(0);
        for (let i = 0; i < lengths.length;) {
          const sym = decode(ch);
          if (sym < 16) lengths[i++] = sym;
          else if (sym === 16) { const r = 3 + bits(2), v = lengths[i - 1];
            for (let j = 0; j < r; j++) lengths[i++] = v; }
          else if (sym === 17) { const r = 3 + bits(3); i += r; }
          else { const r = 11 + bits(7); i += r; }
        }
        lit = huffman(lengths.slice(0, hlit));
        dist = huffman(lengths.slice(hlit));
      } else throw new Error("inflate: bad block type");
      for (;;) {
        const sym = decode(lit);
        if (sym < 256) out.push(sym);
        else if (sym === 256) break;
        else {
          const li = sym - 257;
          const len = LEN_BASE[li] + bits(LEN_EXTRA[li]);
          const dsym = decode(dist);
          const d = DIST_BASE[dsym] + bits(DIST_EXTRA[dsym]);
          let from = out.length - d;
          for (let i = 0; i < len; i++) out.push(out[from++]);
        }
      }
    }
    if (last) break;
  }
  return new Uint8Array(out);
}
function inflateZlib(data) { /* zlib wrapper: 2-byte header, adler32 trailer */
  if (data.length < 2 || ((data[0] << 8) + data[1]) % 31 !== 0)
    throw new Error("not a zlib stream");
  if (data[1] & 0x20) throw new Error("zlib preset dictionary not supported");
  return inflateRaw(data, 2);
}
function concatBytes(parts) {
  let total = 0; for (const p of parts) total += p.length;
  const out = new Uint8Array(total); let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}
async function pipeThrough(transform, bytes) {
  const writer = transform.writable.getWriter();
  writer.write(bytes); writer.close();
  const reader = transform.readable.getReader();
  const chunks = [];
  for (;;) { const { done, value } = await reader.read();
    if (done) break; chunks.push(value); }
  return concatBytes(chunks);
}
async function unzlib(bytes) {
  if (typeof DecompressionStream !== "undefined") {
    try { return await pipeThrough(new DecompressionStream("deflate"), bytes); }
    catch (e) { /* fall through to bundled inflate */ }
  }
  return inflateZlib(bytes);
}
/* ---------- static payload container ----------
   "X68P1" + u32le lengths of wasm, bios, cgrom, disk + the four blobs. */
function parseContainer(buf) {
  const magic = "X68P1";
  for (let i = 0; i < 5; i++)
    if (buf[i] !== magic.charCodeAt(i)) throw new Error("bad payload container");
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const names = ["wasm", "bios", "cgrom", "disk"], out = {};
  let off = 5 + 16;
  for (let i = 0; i < 4; i++) {
    const len = dv.getUint32(5 + i * 4, true);
    out[names[i]] = buf.subarray(off, off + len); off += len;
  }
  return out;
}

/* ---------- WASM core ---------- */
let core = null;          /* wasm exports */
let originalState = null; /* snapshot at the start of the title */
let playing = false, soundOn = true;
let audioCtx = null, audioGain = null, audioNext = 0;
let reserve = 0.05; /* seconds of sound that are booked ahead */

function memU8() { return new Uint8Array(core.memory.buffer); }
function passBytes(bytes) { /* alloc + copy; returns [ptr, len] */
  const ptr = core.alloc(Math.max(1, bytes.length));
  memU8().set(bytes, ptr);
  return [ptr, bytes.length];
}
/* THE framebuffer conversion point. Two core flavours are supported:
   the plain exports (RGBA32) and the x68k_* exports (RGB565,
   little-endian u16 per pixel, as the native renderer produces). Both the
   canvas consumes this function's RGBA output. */
function fbToRgba() {
  const w = core.fb_w(), h = core.fb_h(), ptr = core.fb_ptr();
  const rgba = new Uint8ClampedArray(w * h * 4);
  if (core.fbFormat === "rgb565") {
    const src = new Uint16Array(core.memory.buffer, ptr, w * h);
    for (let i = 0; i < w * h; i++) {
      const v = src[i], r = (v >> 11) & 31, g = (v >> 5) & 63, b = v & 31;
      rgba[i * 4] = (r << 3) | (r >> 2);
      rgba[i * 4 + 1] = (g << 2) | (g >> 4);
      rgba[i * 4 + 2] = (b << 3) | (b >> 2);
      rgba[i * 4 + 3] = 255;
    }
  } else {
    rgba.set(memU8().subarray(ptr, ptr + w * h * 4));
  }
  return { w, h, rgba };
}
/* Adapt the x68k_* exports to the page's internal core shape. */
function adaptCore(x) {
  if (x.init) return x; /* plain-export flavour */
  if (!x.x68k_init) throw new Error("core exports neither init nor x68k_init");
  let snapLen = 0;
  const check = rc => { if (rc !== 0) throw new Error("core returned " + rc); };
  return {
    memory: x.memory, fbFormat: "rgb565",
    alloc: x.x68k_alloc, dealloc: x.x68k_free,
    init: (...a) => check(x.x68k_init(...a)),
    run_frame: () => x.x68k_run_frame(),
    fb_ptr: x.x68k_framebuffer, fb_w: x.x68k_width, fb_h: x.x68k_height,
    key: x.x68k_key, joy: x.x68k_joy,
    audio_ptr: x.x68k_audio_ptr, audio_len: x.x68k_audio_len,
    audio_rate: x.x68k_audio_rate,
    snapshot_ptr: () => { snapLen = x.x68k_snapshot(); return x.x68k_snapshot_ptr(); },
    snapshot_len: () => snapLen,
    restore: (p, l) => check(x.x68k_restore(p, l)),
  };
}

/* ---------- WASM core ---------- */
let playData = null;          /* parsed play.json */
let checkpointData = null;    /* [{frame, data(zlib xor delta)}] */
const checkpointCache = new Map(); /* frame -> rebuilt snapshot bytes */

function memU8() { return new Uint8Array(core.memory.buffer); }
function passBytes(bytes) {
  const ptr = core.alloc(Math.max(1, bytes.length));
  memU8().set(bytes, ptr);
  return [ptr, bytes.length];
}
function fbToRgba() {
  const w = core.fb_w(), h = core.fb_h(), ptr = core.fb_ptr();
  const rgba = new Uint8ClampedArray(w * h * 4);
  if (core.fbFormat === "rgb565") {
    const src = new Uint16Array(core.memory.buffer, ptr, w * h);
    for (let i = 0; i < w * h; i++) {
      const v = src[i], r = (v >> 11) & 31, g = (v >> 5) & 63, b = v & 31;
      rgba[i * 4] = (r << 3) | (r >> 2);
      rgba[i * 4 + 1] = (g << 2) | (g >> 4);
      rgba[i * 4 + 2] = (b << 3) | (b >> 2);
      rgba[i * 4 + 3] = 255;
    }
  } else {
    rgba.set(memU8().subarray(ptr, ptr + w * h * 4));
  }
  return { w, h, rgba };
}
async function loadCore() {
  const parts = parseContainer(await unzlib(b85decode(STATIC_B85)));
  originalState = await unzlib(b85decode(STATE_B85));
  playData = JSON.parse(new TextDecoder().decode(await unzlib(b85decode(PLAY_B85))));
  checkpointData = parseCheckpoints(b85decode(CHECKPOINTS_B85));
  const { instance } = await WebAssembly.instantiate(parts.wasm, {});
  core = adaptCore(instance.exports);
  const args = [];
  for (const name of ["bios", "cgrom", "disk"]) args.push(...passBytes(parts[name]));
  args.push(...passBytes(originalState));
  core.init(...args);
  for (let i = 0; i < args.length; i += 2) core.dealloc(args[i], Math.max(1, args[i + 1]));
  return core;
}
function snapshotBytes() {
  const ptr = core.snapshot_ptr(), len = core.snapshot_len();
  return memU8().slice(ptr, ptr + len);
}
function restoreBytes(state) {
  const [ptr, len] = passBytes(state);
  core.restore(ptr, len);
  core.dealloc(ptr, Math.max(1, len));
}
/* Checkpoint container: "X68C1" + u32le count + per item u32le frame,
   u32le length, zlib(snapshot XOR previous snapshot). */
function parseCheckpoints(buf) {
  const magic = "X68C1";
  for (let i = 0; i < 5; i++)
    if (buf[i] !== magic.charCodeAt(i)) throw new Error("bad checkpoint container");
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const count = dv.getUint32(5, true);
  const out = [];
  let off = 9;
  for (let i = 0; i < count; i++) {
    const frame = dv.getUint32(off, true), len = dv.getUint32(off + 4, true);
    out.push({ frame, data: buf.subarray(off + 8, off + 8 + len) });
    off += 8 + len;
  }
  return out;
}
async function checkpointSnapshot(frame) {
  if (checkpointCache.has(frame)) return checkpointCache.get(frame);
  let prev = null, snap = null;
  for (const c of checkpointData) {
    if (checkpointCache.has(c.frame)) { snap = checkpointCache.get(c.frame); }
    else {
      const delta = await unzlib(c.data);
      snap = new Uint8Array(delta.length);
      for (let i = 0; i < delta.length; i++)
        snap[i] = delta[i] ^ (prev && i < prev.length ? prev[i] : 0);
      checkpointCache.set(c.frame, snap);
    }
    prev = snap;
    if (c.frame === frame) return snap;
  }
  throw new Error("no checkpoint at frame " + frame);
}

/* ---------- recorded input ---------- */
const KEYMAP = { /* KeyboardEvent.code -> X68000 scan code */
  Escape:0x01, Digit1:0x02, Digit2:0x03, Digit3:0x04, Digit4:0x05, Digit5:0x06,
  Digit6:0x07, Digit7:0x08, Digit8:0x09, Digit9:0x0A, Digit0:0x0B,
  Minus:0x0C, Equal:0x0D, Backslash:0x0E, Backspace:0x0F, Tab:0x10,
  KeyQ:0x11, KeyW:0x12, KeyE:0x13, KeyR:0x14, KeyT:0x15, KeyY:0x16, KeyU:0x17,
  KeyI:0x18, KeyO:0x19, KeyP:0x1A, BracketLeft:0x1C, Enter:0x1D, NumpadEnter:0x1D,
  KeyA:0x1E, KeyS:0x1F, KeyD:0x20, KeyF:0x21, KeyG:0x22, KeyH:0x23, KeyJ:0x24,
  KeyK:0x25, KeyL:0x26, Semicolon:0x27, Quote:0x28, BracketRight:0x29,
  KeyZ:0x2A, KeyX:0x2B, KeyC:0x2C, KeyV:0x2D, KeyB:0x2E, KeyN:0x2F, KeyM:0x30,
  Comma:0x31, Period:0x32, Slash:0x33, Space:0x35,
  ArrowLeft:0x3B, ArrowUp:0x3C, ArrowRight:0x3D, ArrowDown:0x3E,
  ShiftLeft:0x70, ShiftRight:0x70, ControlLeft:0x71, ControlRight:0x71
};
const JOYMAP = { ArrowUp:0x01, ArrowDown:0x02, ArrowLeft:0x04, ArrowRight:0x08,
                 KeyZ:0x20, Space:0x20, KeyX:0x40 }; /* core PPI joy bits */
const GAME_KEYS = new Set([...Object.keys(JOYMAP)]);

let eventsByFrame = new Map();
function indexEvents() {
  eventsByFrame = new Map();
  for (const e of playData.events) {
    if (!eventsByFrame.has(e.f)) eventsByFrame.set(e.f, []);
    eventsByFrame.get(e.f).push(e);
  }
}
/* Held state after applying every event with f < frame. */
function heldAt(frame) {
  const keys = new Set(), joy = new Set();
  for (const e of playData.events) {
    if (e.f >= frame) break;
    if (e.k !== undefined) {
      const code = KEYMAP[e.k];
      if (code !== undefined) { if (e.d) keys.add(code); else keys.delete(code); }
      const bit = JOYMAP[e.k];
      if (bit) { if (e.d) joy.add("k:" + bit); else joy.delete("k:" + bit); }
    } else if (e.j !== undefined) {
      if (e.d) joy.add("j:" + e.j); else joy.delete("j:" + e.j);
    }
  }
  return { keys, joy };
}

/* ---------- browser UI (skipped when there is no page, e.g. in tests) ---------- */
function initUi() {
  const cv = document.getElementById("cv");
  if (!cv) return;
  const ctx = cv.getContext("2d");
  const msg = document.getElementById("msg");
  const btnPlay = document.getElementById("btnPlay");
  const btnAgain = document.getElementById("btnAgain");
  const btnWatch = document.getElementById("btnWatch");
  const seek = document.getElementById("seek");
  const timeEl = document.getElementById("time");
  for (const node of Array.from(document.body.childNodes))
    if (node.nodeType === 3) node.remove();

  let ready = false;
  let mode = "ready"; /* ready | replay | yours */
  let playing = false, soundOn = true;
  let frame = 0;      /* frames already run in the recorded play */
  let lastTime = 0, acc = 0, frameMs = 1000 / FPS;
  let audioCtx = null, audioGain = null, audioNext = 0, reserve = 0.05;
  let heldKeys = new Set(), heldJoy = new Set();   /* recorded input state */
  const userJoy = new Set(), userKeys = new Set(); /* live input after takeover */
  let takeoverState = null, takeoverFrame = 0;
  let seekDragging = false; /* only while dragging does updateTime leave the bar alone */
  let loopRunning = false;  /* exactly one frameLoop chain, however often play is pressed */
  let scheduledAudio = [];  /* buffer sources booked ahead, so they can be stopped */

  const who = "haruka_appsのプレイ";
  const whoEn = "haruka_apps's play";
  function setMsg(en, ja) { msg.textContent = en + " / " + ja; }
  function fmt(f) { const s = Math.floor(f / FPS);
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); }
  function updateTime() {
    seek.max = FRAMES;
    if (!seekDragging) seek.value = Math.min(frame, FRAMES);
    timeEl.textContent = fmt(Math.min(frame, FRAMES)) + " / " + fmt(FRAMES);
  }
  function draw() {
    const { w, h, rgba } = fbToRgba();
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    ctx.putImageData(new ImageData(rgba, w, h), 0, 0);
  }
  function pushJoy() {
    let bits = 0;
    const src = mode === "yours" ? userJoy : heldJoy;
    for (const id of src) bits |= Number(id.split(":")[1]);
    if (core) core.joy(bits);
  }
  function ensureAudio() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audioCtx = new AC();
      audioGain = audioCtx.createGain();
      audioGain.gain.value = soundOn ? 1 : 0;
      audioGain.connect(audioCtx.destination);
      audioNext = 0;
    }
    if (audioCtx.state === "suspended") audioCtx.resume();
  }
  function playAudioFrame() {
    if (!audioCtx || !soundOn) return;
    const ptr = core.audio_ptr(), len = core.audio_len();
    if (!len) return;
    const rate = core.audio_rate ? core.audio_rate() : AUDIO_RATE;
    const src = new Int16Array(core.memory.buffer, ptr, len);
    const frames = Math.floor(len / 2);
    const buf = audioCtx.createBuffer(2, frames, rate);
    for (let ch = 0; ch < 2; ch++) {
      const dst = buf.getChannelData(ch);
      for (let i = 0; i < frames; i++) dst[i] = src[i * 2 + ch] * VOLUME / 32768;
    }
    const node = audioCtx.createBufferSource();
    node.buffer = buf; node.connect(audioGain);
    node.onended = () => {
      const i = scheduledAudio.indexOf(node);
      if (i >= 0) scheduledAudio.splice(i, 1);
    };
    const now = audioCtx.currentTime;
    if (audioNext < now + 0.005) {
      if (audioNext) reserve = Math.min(0.12, reserve * 1.3);
      audioNext = now + reserve;
    }
    if (audioNext > now + reserve + 0.1) return;
    node.start(audioNext);
    scheduledAudio.push(node);
    audioNext += frames / rate;
  }
  function stopScheduledAudio() {
    for (const node of scheduledAudio) {
      node.onended = null;
      try { node.stop(); } catch (e) { /* already ended */ }
    }
    scheduledAudio = [];
    audioNext = 0;
  }
  function applyRecorded(f) {
    for (const e of eventsByFrame.get(f) || []) {
      if (e.k !== undefined) {
        const code = KEYMAP[e.k];
        if (code !== undefined) {
          if (e.d) heldKeys.add(code); else heldKeys.delete(code);
          core.key(code, e.d ? 1 : 0);
        }
        const bit = JOYMAP[e.k];
        if (bit) { if (e.d) heldJoy.add("k:" + bit); else heldJoy.delete("k:" + bit); }
      } else if (e.j !== undefined) {
        if (e.d) heldJoy.add("j:" + e.j); else heldJoy.delete("j:" + e.j);
      }
    }
    pushJoy();
  }
  function releaseRecorded() {
    for (const code of heldKeys) core.key(code, 0);
    heldKeys.clear(); heldJoy.clear();
    core.joy(0);
  }
  function releaseUser() {
    for (const code of userKeys) core.key(code, 0);
    userKeys.clear(); userJoy.clear();
    if (mode === "yours") core.joy(0);
  }
  let padBits = 0;
  function pollGamepad() {
    if (!ready || !navigator.getGamepads) return;
    let bits = 0;
    try {
      for (const gp of navigator.getGamepads()) {
        if (!gp) continue;
        const b = i => gp.buttons[i] && gp.buttons[i].pressed;
        if (b(12) || gp.axes[1] < -0.5) bits |= 0x01;
        if (b(13) || gp.axes[1] > 0.5) bits |= 0x02;
        if (b(14) || gp.axes[0] < -0.5) bits |= 0x04;
        if (b(15) || gp.axes[0] > 0.5) bits |= 0x08;
        if (b(0)) bits |= 0x20;
        if (b(1)) bits |= 0x40;
      }
    } catch (e) { return; }
    if (bits === padBits) return;
    const pressed = bits & ~padBits;
    padBits = bits;
    if (mode !== "yours") {
      if (pressed) { /* take over, then hand the pressed buttons over */
        takeover();
        for (const bit of [1, 2, 4, 8, 32, 64])
          if (bits & bit) userJoy.add("g:" + bit);
        pushJoy();
      }
      return;
    }
    for (const id of Array.from(userJoy)) if (id.startsWith("g:")) userJoy.delete(id);
    for (const bit of [1, 2, 4, 8, 32, 64])
      if (bits & bit) userJoy.add("g:" + bit);
    pushJoy();
  }
  function stepFrame() {
    if (mode === "replay") {
      if (frame >= FRAMES) { setPlaying(false);
        setMsg("The video ended. Press a game key to play on from here, or watch again.",
               "動画は終わりました。ゲームのキーを押すとここから遊べます。");
        return false; }
      applyRecorded(frame);
      core.run_frame();
      frame++;
      updateTime();
    } else {
      core.run_frame();
    }
    const alen = core.audio_len();
    if (alen > 0) {
      const rate = core.audio_rate ? core.audio_rate() : AUDIO_RATE;
      frameMs = Math.min(50, Math.max(5, (alen / 2) / rate * 1000));
    }
    playAudioFrame();
    return true;
  }
  function startLoop() {
    if (loopRunning) return;
    loopRunning = true;
    requestAnimationFrame(frameLoop);
  }
  function frameLoop(now) {
    if (!playing) { loopRunning = false; return; }
    requestAnimationFrame(frameLoop);
    if (!lastTime) lastTime = now;
    acc += Math.min(250, now - lastTime); lastTime = now;
    let steps = 0;
    while (acc >= frameMs && steps < 4) {
      if (!stepFrame()) break;
      acc -= frameMs; steps++;
    }
    if (steps === 4) acc = 0;
    if (steps) draw();
  }
  function setPlaying(on) {
    if (!ready) return;
    if (on && mode === "ready") mode = "replay";
    if (on && mode === "replay" && frame >= FRAMES) { seekTo(0); }
    playing = on;
    btnPlay.textContent = on ? "⏸ Pause / 一時停止" : "▶ Play / 再生";
    if (on) {
      ensureAudio(); lastTime = 0; acc = 0; audioNext = 0;
      startLoop();
      if (mode === "yours") setMsg("Your turn. Arrow keys / Z / X / Space.",
                                   "あなたの番です。矢印キー／Z／X／スペースで操作できます。");
      else setMsg(`Playing: ${whoEn}. Press a game key to take over from there.`,
                  `再生中：${who}。キーを押すと、そこから交代`);
    } else {
      stopScheduledAudio();
      setMsg(mode === "yours" ? "Paused. It is still your turn."
                              : "Paused. Press a game key to take over from here.",
             mode === "yours" ? "一時停止中。あなたの番のままです。"
                              : "一時停止中。キーを押すと、そこから交代");
    }
  }
  /* Take over at the current instant: remember the state, stop the
     recorded input, let go of every held key, then the caller hands
     the pressed key to the game. */
  function takeover() {
    if (!ready || mode === "yours") return;
    takeoverState = snapshotBytes();
    takeoverFrame = frame;
    releaseRecorded();
    releaseUser();
    mode = "yours";
    btnAgain.disabled = false;
    btnWatch.disabled = false;
    ensureAudio();
    if (!playing) setPlaying(true);
    else setMsg("Your turn. Arrow keys / Z / X / Space.",
                "あなたの番です。矢印キー／Z／X／スペースで操作できます。");
  }
  async function seekTo(target) {
    if (!ready) return;
    target = Math.max(0, Math.min(FRAMES, Math.round(target)));
    const wasPlaying = playing;
    playing = false;
    let cp = checkpointData[0];
    for (const c of checkpointData) if (c.frame <= target) cp = c;
    restoreBytes(await checkpointSnapshot(cp.frame));
    frame = cp.frame;
    const held = heldAt(frame);
    heldKeys = held.keys; heldJoy = held.joy;
    mode = "replay";
    pushJoy();
    while (frame < target) { applyRecorded(frame); core.run_frame(); frame++; }
    stopScheduledAudio();
    draw(); updateTime();
    if (wasPlaying && frame < FRAMES) setPlaying(true);
    else { btnPlay.textContent = "▶ Play / 再生";
      setMsg(`Paused at ${fmt(frame)}. Press a game key to take over from here.`,
             `${fmt(frame)} で一時停止中。キーを押すと、そこから交代`); }
  }
  cv.addEventListener("click", () => setPlaying(!playing));
  btnPlay.addEventListener("click", e => { setPlaying(!playing); e.currentTarget.blur(); });
  const btnSound = document.getElementById("btnSound");
  btnSound.addEventListener("click", e => {
    soundOn = !soundOn;
    if (audioGain) audioGain.gain.value = soundOn ? 1 : 0;
    btnSound.textContent = soundOn ? "🔊 Sound on / 音あり" : "🔇 Sound off / 音なし";
    e.currentTarget.blur();
  });
  document.getElementById("btnPad").addEventListener("click", e => {
    document.getElementById("pad").classList.toggle("show");
    e.currentTarget.blur();
  });
  btnAgain.addEventListener("click", e => {
    e.currentTarget.blur();
    if (!takeoverState) return;
    stopScheduledAudio();
    restoreBytes(takeoverState);
    frame = takeoverFrame;
    const held = heldAt(frame);
    heldKeys = held.keys; heldJoy = held.joy;
    mode = "yours";
    releaseRecorded(); releaseUser();
    draw(); updateTime();
    setPlaying(true);
  });
  btnWatch.addEventListener("click", e => {
    e.currentTarget.blur();
    if (!takeoverState) return;
    stopScheduledAudio();
    restoreBytes(takeoverState);
    frame = takeoverFrame;
    const held = heldAt(frame);
    heldKeys = held.keys; heldJoy = held.joy;
    mode = "replay";
    releaseUser();
    pushJoy();
    draw(); updateTime();
    setPlaying(true);
  });
  document.getElementById("btnStart").addEventListener("click", e => {
    e.currentTarget.blur();
    seekTo(0);
  });
  seek.addEventListener("pointerdown", () => { seekDragging = true; });
  seek.addEventListener("pointerup", () => { seekDragging = false; });
  seek.addEventListener("pointercancel", () => { seekDragging = false; });
  seek.addEventListener("change", () => {
    seekDragging = false;
    seekTo(Number(seek.value));
    seek.blur();
  });

  window.addEventListener("keydown", e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (!ready) return;
    if (!GAME_KEYS.has(e.code) && KEYMAP[e.code] === undefined) return;
    e.preventDefault();
    if (e.repeat) return;
    if (mode !== "yours") {
      if (!GAME_KEYS.has(e.code)) return; /* only game keys take over */
      takeover();
    }
    const code = KEYMAP[e.code];
    if (code !== undefined) { userKeys.add(code); core.key(code, 1); }
    if (JOYMAP[e.code]) { userJoy.add("k:" + JOYMAP[e.code]); pushJoy(); }
  });
  window.addEventListener("keyup", e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (!ready || mode !== "yours") return;
    const code = KEYMAP[e.code];
    if (code !== undefined) { userKeys.delete(code); core.key(code, 0); }
    if (JOYMAP[e.code]) { userJoy.delete("k:" + JOYMAP[e.code]); pushJoy(); }
  });
  window.addEventListener("blur", () => {
    if (!ready) return;
    if (mode === "yours") releaseUser();
  });

  const TOUCH_KEY = { 1:0x3C, 2:0x3E, 4:0x3B, 8:0x3D, 32:0x35 };
  for (const btn of document.querySelectorAll("#pad button[data-joy]")) {
    const bit = Number(btn.dataset.joy);
    const press = e => { e.preventDefault(); if (!ready) return;
      if (mode !== "yours") takeover();
      userJoy.add("t:" + bit); pushJoy();
      if (TOUCH_KEY[bit]) { userKeys.add(TOUCH_KEY[bit]); core.key(TOUCH_KEY[bit], 1); } };
    const release = e => { e.preventDefault(); if (!ready || mode !== "yours") return;
      userJoy.delete("t:" + bit); pushJoy();
      if (TOUCH_KEY[bit]) { userKeys.delete(TOUCH_KEY[bit]); core.key(TOUCH_KEY[bit], 0); } };
    btn.addEventListener("pointerdown", press);
    btn.addEventListener("pointerup", release);
    btn.addEventListener("pointercancel", release);
    btn.addEventListener("pointerleave", release);
    btn.addEventListener("contextmenu", e => e.preventDefault());
  }

  (function padLoop() {
    requestAnimationFrame(padLoop);
    pollGamepad();
  })();

  loadCore().then(() => {
    indexEvents();
    ready = true;
    const img = new Image();
    img.onload = () => { cv.width = img.naturalWidth; cv.height = img.naturalHeight;
      ctx.imageSmoothingEnabled = false; ctx.drawImage(img, 0, 0);
      /* a big play triangle over the title picture, before the click */
      const cx = cv.width / 2, cy = cv.height / 2, r = cv.width / 4;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 1.25, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(0,0,0,0.35)";
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.55, cy - r);
      ctx.lineTo(cx - r * 0.55, cy + r);
      ctx.lineTo(cx + r * 0.95, cy);
      ctx.closePath();
      ctx.fillStyle = "rgba(255,255,255,0.92)";
      ctx.fill();
      ctx.lineWidth = Math.max(2, cv.width / 64);
      ctx.strokeStyle = "rgba(0,0,0,0.55)";
      ctx.stroke(); };
    img.src = URL.createObjectURL(new Blob([b85decode(FIRST_B85)], { type: "image/png" }));
    updateTime();
    setMsg(`Click to play: ${whoEn}, performed again by the X68000 inside. Press a game key to take over.`,
           `クリックで再生：${who}を、中のX68000がその場で演じます。キーを押すと交代できます。`);
  }).catch(e => setMsg("Failed to load: " + e.message, "読み込みに失敗しました: " + e.message));
}
if (typeof document !== "undefined") initUi();

/* exposed for the test harness; harmless in the page */
globalThis.__x68mp4 = { B85, b85encode, b85decode, inflateZlib, parseContainer,
  parseCheckpoints, adaptCore, KEYMAP, JOYMAP,
  STATIC_B85, STATE_B85, PLAY_B85, CHECKPOINTS_B85, FIRST_B85,
  FRAMES, VOLUME, FRAMES_SHA256, PCM_SHA256, SELF_TEXT };
