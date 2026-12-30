#!/usr/bin/env node
/* Page-behaviour checks, run against the page inside the finished
   deeper.mp4 itself, with a stub DOM (no real browser). One check for
   each of the page fixes:
     2. the time bar keeps moving after it has been touched once
        (change blurs it; only dragging holds it still), and buttons
        blur after a click so Space does not press them again
     3. a gamepad can take over while paused / on the first screen
        (polling runs always, not only while playing)
     4. browser shortcuts (Cmd/Ctrl/Alt + key) are left alone
     5. "again" / "back to the video" while playing never multiply
        the frame loop, and sound booked ahead is stopped
   Plus the first picture: the title picture with a big play triangle.
   Usage: node tools/test_page.mjs [deeper.mp4] */
import { readFileSync } from "node:fs";
import vm from "node:vm";

const path = process.argv[2] || "deeper.mp4";
const buf = readFileSync(path);
/* free box is the second box */
const freeSize = buf.readUInt32BE(32);
if (buf.toString("ascii", 36, 40) !== "free") throw new Error("no free box");
const html = buf.subarray(40, 32 + freeSize).toString("utf8");
const script = html.slice(html.indexOf("<script>") + 8,
                          html.lastIndexOf("</scr" + "ipt>"));

const checks = {};
const fail = m => { console.log(JSON.stringify({ file: path, checks, error: m }, null, 1));
                    process.exit(1); };
const ok = (cond, m) => { if (!cond) fail(m); };

/* ---------- stub DOM ---------- */
class El {
  constructor(id) {
    this.id = id; this.listeners = {}; this.textContent = "";
    this.disabled = false; this.value = 0; this.max = 0;
    this.width = 0; this.height = 0; this.dataset = {};
    this.blurCount = 0;
    const classes = new Set();
    this.classList = { toggle: c => classes.has(c) ? classes.delete(c) : classes.add(c),
                       add: c => classes.add(c), remove: c => classes.delete(c),
                       contains: c => classes.has(c) };
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatch(type, event = {}) {
    event.currentTarget = this;
    event.preventDefault ||= function () { this.prevented = true; };
    for (const fn of this.listeners[type] || []) fn(event);
    return event;
  }
  blur() { this.blurCount++; if (documentStub.activeElement === this)
             documentStub.activeElement = null; }
}
const ctxCalls = [];
const ctx = new Proxy({}, { get: (t, k) => {
  if (k in t) return t[k];
  return (...a) => ctxCalls.push([k, ...a]);
}, set: (t, k, v) => { t[k] = v; return true; } });
const els = {};
for (const id of ["cv", "msg", "btnPlay", "btnSound", "btnPad", "btnAgain",
                  "btnWatch", "btnStart", "seek", "time", "pad"])
  els[id] = new El(id);
els.cv.getContext = () => ctx;
els.btnAgain.disabled = true; els.btnWatch.disabled = true;
const padButtons = [1, 4, 8, 2, 64, 32].map(bit => {
  const b = new El("pad" + bit); b.dataset.joy = String(bit); return b;
});
const documentStub = {
  currentScript: { textContent: script },
  createElement: () => new El("created"),
  head: { appended: [], append(el) { this.appended.push(el); } },
  getElementById: id => els[id] || null,
  querySelectorAll: () => padButtons,
  body: { childNodes: [] },
  activeElement: null,
};
const windowListeners = {};
const audioSources = [];
class AudioContextStub {
  constructor() { this.currentTime = 0; this.state = "running";
                  this.destination = {}; AudioContextStub.last = this; }
  createGain() { return { gain: { value: 1 }, connect() {} }; }
  createBuffer(ch, frames) {
    return { getChannelData: () => new Float32Array(frames) };
  }
  createBufferSource() {
    const node = { buffer: null, onended: null, startedAt: null, stopCount: 0,
                   connect() {}, start(t) { this.startedAt = t; },
                   stop() { this.stopCount++; } };
    audioSources.push(node);
    return node;
  }
  resume() {}
}
let gamepads = [];
let rafQueue = [];
const sandbox = {
  console, TextEncoder, TextDecoder, Blob, setTimeout,
  DecompressionStream,
  URL: { createObjectURL: () => "blob:stub" },
  Image: class { constructor() { this.naturalWidth = 256; this.naturalHeight = 256; }
                 set src(v) { queueMicrotask(() => this.onload && this.onload()); } },
  ImageData: class { constructor(data, w, h) { this.data = data; this.width = w; this.height = h; } },
  document: documentStub,
  navigator: { getGamepads: () => gamepads },
  window: { AudioContext: AudioContextStub,
            addEventListener: (type, fn) => (windowListeners[type] ||= []).push(fn) },
  requestAnimationFrame: fn => { rafQueue.push(fn); },
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(script, sandbox);

let nowMs = 0;
function runRaf(steps = 1) {
  for (let i = 0; i < steps; i++) {
    nowMs += 17;
    if (AudioContextStub.last) AudioContextStub.last.currentTime = nowMs / 1000;
    const queue = rafQueue; rafQueue = [];
    for (const fn of queue) fn(nowMs);
  }
}
function keydown(event) {
  event.preventDefault ||= function () { this.prevented = true; };
  for (const fn of windowListeners.keydown || []) fn(event);
  return event;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* wait for the page to load its core */
for (let i = 0; i < 200 && !els.msg.textContent.includes("Click to play"); i++)
  await sleep(10);
ok(els.msg.textContent.includes("Click to play"),
   "page did not become ready: " + els.msg.textContent);

/* 1. title picture + big play triangle */
await sleep(0);
const drawn = ctxCalls.map(c => c[0]);
ok(drawn.includes("drawImage"), "first picture was not drawn");
ok(drawn.includes("arc") && drawn.filter(n => n === "lineTo").length >= 2,
   "play triangle was not drawn over the first picture");
checks.firstPicture = "title picture drawn with a big play triangle over it " +
  "(canvas calls: " + [...new Set(drawn)].join(",") + ")";

/* 4. browser shortcuts are left alone */
for (const ev of [{ code: "ArrowLeft", ctrlKey: true },
                  { code: "KeyR", metaKey: true },
                  { code: "ArrowRight", altKey: true }]) {
  const e = keydown(ev);
  ok(!e.prevented, `shortcut ${ev.code} was preventDefault-ed`);
}
ok(els.btnAgain.disabled, "a browser shortcut took over the play");
checks.shortcuts = "Ctrl/Cmd/Alt + key: not prevented, no takeover";

/* 3. gamepad takeover while not playing (first screen) */
gamepads = [{ buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: i === 0 })),
              axes: [0, 0] }];
runRaf(2);
ok(!els.btnAgain.disabled, "gamepad button on the first screen did not take over");
ok(els.msg.textContent.includes("Your turn"),
   "after gamepad takeover the message is not 'Your turn': " + els.msg.textContent);
gamepads = [{ buttons: Array.from({ length: 16 }, () => ({ pressed: false })),
              axes: [0, 0] }];
runRaf(2);
checks.gamepad = "gamepad button takes over on the first screen (not playing)";

/* 5. one frame loop only; booked sound is stopped */
runRaf(30); /* let it play and book some sound ahead */
ok(audioSources.length > 0, "no sound was booked while playing");
for (const btn of [els.btnAgain, els.btnWatch, els.btnAgain, els.btnWatch]) {
  const booked = audioSources.filter(n => n.startedAt !== null && n.stopCount === 0);
  const blurs = btn.blurCount;
  btn.dispatch("click");
  ok(btn.blurCount === blurs + 1, btn.id + " did not blur after click");
  ok(booked.every(n => n.stopCount >= 1),
     btn.id + " left previously booked sound playing");
  runRaf(5);
  const loops = rafQueue.filter(fn => fn.name === "frameLoop").length;
  ok(loops === 1, `frameLoop chains after ${btn.id}: ${loops}, expected 1`);
}
checks.frameLoop = "again/watch clicks while playing keep exactly one " +
  "frameLoop chain, stop previously booked sound, and blur the button";

/* 2. time bar: held only while dragging; change blurs; then it moves */
els.btnWatch.dispatch("click"); /* back to the recorded play */
runRaf(5);
documentStub.activeElement = els.seek;
els.seek.dispatch("pointerdown");
els.seek.value = 1234;
runRaf(10);
ok(Number(els.seek.value) === 1234,
   "time bar moved while dragging: " + els.seek.value);
els.seek.value = 600;
const seekBlurs = els.seek.blurCount;
els.seek.dispatch("change");
ok(els.seek.blurCount === seekBlurs + 1, "seek did not blur after change");
ok(documentStub.activeElement === null, "seek is still the active element");
for (let i = 0; i < 100 && Number(els.seek.value) <= 600; i++) {
  await sleep(20); /* seekTo is async (checkpoint rebuild) */
  runRaf(10);
}
ok(Number(els.seek.value) > 600,
   "time bar did not move after being touched once: " + els.seek.value);
const playBlurs = els.btnPlay.blurCount;
els.btnPlay.dispatch("click"); /* pause */
ok(els.btnPlay.blurCount === playBlurs + 1, "btnPlay did not blur after click");
checks.seek = "bar held while dragging, change blurs it, and afterwards " +
  "updateTime moves it again (value reached " + els.seek.value + ")";

console.log(JSON.stringify({ file: path, checks }, null, 1));
