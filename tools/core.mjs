/* Shared Node helpers for the build/check tools. The browser pages carry
   their own copy of the loading code (they must run from one file). */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

export const sha256 = b => createHash("sha256").update(b).digest("hex");

export async function bootFromParts(wasm, parts, state = new Uint8Array(0)) {
  const { instance } = await WebAssembly.instantiate(wasm, {});
  const x = instance.exports;
  const put = d => { const p = x.alloc(Math.max(1, d.length));
    new Uint8Array(x.memory.buffer).set(d, p); return [p, d.length]; };
  const a = [];
  for (const name of ["bios", "cgrom", "disk"]) a.push(...put(parts[name]));
  a.push(...put(state));
  if (x.init(...a) !== 0) throw new Error("init failed");
  return x;
}
export async function boot(wasmPath, srcDir, state = new Uint8Array(0)) {
  const parts = { bios: readFileSync(`${srcDir}/bios.bin`),
                  cgrom: readFileSync(`${srcDir}/cgrom.dat`),
                  disk: readFileSync(`${srcDir}/DEEPER-VOICE.XDF`) };
  return bootFromParts(readFileSync(wasmPath), parts, state);
}
export const fbOf = x => { const w = x.fb_w(), h = x.fb_h();
  return { w, h, rgba: Buffer.from(new Uint8Array(x.memory.buffer)
    .slice(x.fb_ptr(), x.fb_ptr() + w * h * 4)) }; };
export const snapshotOf = x => { const p = x.snapshot_ptr();
  return Buffer.from(new Uint8Array(x.memory.buffer).slice(p, p + x.snapshot_len())); };
export function restore(x, state) {
  const p = x.alloc(Math.max(1, state.length));
  new Uint8Array(x.memory.buffer).set(state, p);
  const rc = x.restore ? x.restore(p, state.length) : 0;
  x.dealloc(p, Math.max(1, state.length));
  if (rc !== 0) throw new Error("restore failed " + rc);
}

/* KeyboardEvent.code -> X68000 scan code (same table as the pages). */
export const KEYMAP = {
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
export const JOYMAP = { ArrowUp:0x01, ArrowDown:0x02, ArrowLeft:0x04,
                        ArrowRight:0x08, KeyZ:0x20, Space:0x20, KeyX:0x40 };

/* play.json events: {f, k:"ArrowLeft", d:1|0} for a keyboard key, or
   {f, j:32, d:1|0} for a joystick bit (touch pad / gamepad).
   An event at frame f is applied before frame f runs (frame 0 is the
   first frame after the title snapshot). A keyboard event also drives
   the joystick bit it maps to, exactly as the pages do, so a recording
   made with the keyboard replays the same in the tools and the page. */
export function makeInput(play) {
  const byFrame = new Map();
  for (const e of play.events) {
    if (!byFrame.has(e.f)) byFrame.set(e.f, []);
    byFrame.get(e.f).push(e);
  }
  const heldKeys = new Set(), heldJoy = new Set();
  return {
    heldKeys, heldJoy,
    apply(x, frame) {
      for (const e of byFrame.get(frame) || []) {
        if (e.k !== undefined) {
          const code = KEYMAP[e.k];
          if (code !== undefined) {
            if (e.d) heldKeys.add(code); else heldKeys.delete(code);
            x.key(code, e.d ? 1 : 0);
          }
          const bit = JOYMAP[e.k];
          if (bit) { if (e.d) heldJoy.add("k:" + bit); else heldJoy.delete("k:" + bit); }
        } else if (e.j !== undefined) {
          if (e.d) heldJoy.add("j:" + e.j); else heldJoy.delete("j:" + e.j);
        }
      }
      let bits = 0;
      for (const id of heldJoy) bits |= Number(id.split(":")[1]);
      x.joy(bits);
      return bits;
    },
    releaseAll(x) {
      for (const code of heldKeys) x.key(code, 0);
      heldKeys.clear(); heldJoy.clear(); x.joy(0);
    }
  };
}
export function validatePlay(play) {
  if (!play || play.version !== 1) throw new Error("play.json version must be 1");
  if (!Number.isInteger(play.frames) || play.frames <= 0 || play.frames > 8400)
    throw new Error("play.json frames must be 1..8400 (2 min 20 s at 60 fps)");
  if (!Array.isArray(play.events)) throw new Error("play.json events must be an array");
  let prev = -1;
  for (const e of play.events) {
    if (!Number.isInteger(e.f) || e.f < 0 || e.f >= play.frames)
      throw new Error("event frame out of range: " + JSON.stringify(e));
    if (e.f < prev) throw new Error("events not sorted by frame");
    prev = e.f;
    if ((e.k === undefined) === (e.j === undefined))
      throw new Error("event needs exactly one of k/j: " + JSON.stringify(e));
    if (e.k !== undefined && KEYMAP[e.k] === undefined)
      throw new Error("unknown key " + e.k);
    if (e.j !== undefined && ![1,2,4,8,32,64].includes(e.j))
      throw new Error("unknown joy bit " + e.j);
    if (e.d !== 0 && e.d !== 1) throw new Error("event d must be 0 or 1");
  }
  return play;
}
