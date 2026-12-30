#!/usr/bin/env node
/* Capture a play: cold-boot DEEPER to just before the title screen
   (cold-boot frame 432, as in x68k-mp3), snapshot, then replay
   play.json from that snapshot. Every frame's picture is piped to
   ffmpeg (scaled x2 with nearest neighbour (512x512: at x4 the 140 s real play was about 41 MB of video alone at CRF 25, far over the 15 MB goal; x2 is still an exact integer scale with no blur), H.264 yuv420p, 60 fps)
   and every audio sample is written out, multiplied by exactly
   VOLUME (3, or the largest smaller integer that does not clip).
   Also writes the snapshot, a checkpoint snapshot every 600 frames
   (10 s, for the page's time bar), the first frame as a PNG, and
   play-meta.json with SHA-256 hashes of the pictures and the audio
   before encoding.
   Usage: node tools/capture_play.mjs <wasm> <srcDir> <play.json> <outDir> [crf] [preset] */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { deflateSync, crc32 } from "node:zlib";
import { boot, fbOf, snapshotOf, makeInput, validatePlay, sha256 } from "./core.mjs";

const [wasmPath, srcDir, playPath, outDir, crf = "20", preset = "medium"] =
  process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const play = validatePlay(JSON.parse(readFileSync(playPath, "utf8")));

/* 1. cold boot to just before the title, snapshot */
let x = await boot(wasmPath, srcDir);
let state = null;
for (let i = 1; i <= 432; i++) { x.run_frame(); if (i === 432) state = snapshotOf(x); }
writeFileSync(`${outDir}/state.bin`, state);

/* 2. replay, streaming pictures to ffmpeg */
x = await boot(wasmPath, srcDir, state);
const input = makeInput(play);
const ff = spawn("ffmpeg", ["-v", "error", "-y",
  "-f", "rawvideo", "-pix_fmt", "rgba", "-s", "256x256", "-r", "60", "-i", "-",
  "-an", "-vf", "scale=512:512:flags=neighbor", "-c:v", "libx264",
  "-pix_fmt", "yuv420p", "-crf", crf, "-preset", preset, "-g", "120",
  "-movflags", "+faststart", `${outDir}/video.mp4`],
  { stdio: ["pipe", "inherit", "inherit"] });
const ffDone = new Promise((res, rej) => ff.on("close", c =>
  c === 0 ? res() : rej(new Error("ffmpeg video encode exit " + c))));

const frameHash = createHash("sha256");
const rawChunks = [];
const checkpoints = []; /* {frame, zlib snapshot} at 0,600,1200,... */
let firstFrame = null, peakRaw = 0;
for (let f = 0; f < play.frames; f++) {
  if (f % 600 === 0) checkpoints.push({ frame: f, snap: snapshotOf(x) });
  input.apply(x, f);
  x.run_frame();
  const { w, h, rgba } = fbOf(x);
  if (w !== 256 || h !== 256) throw new Error(`framebuffer ${w}x${h}, expected 256x256`);
  if (f === 0) firstFrame = rgba;
  frameHash.update(rgba);
  if (!ff.stdin.write(rgba)) await new Promise(r => ff.stdin.once("drain", r));
  const len = x.audio_len();
  const raw = new Int16Array(x.memory.buffer, x.audio_ptr(), len);
  for (let j = 0; j < len; j++) if (Math.abs(raw[j]) > peakRaw) peakRaw = Math.abs(raw[j]);
  rawChunks.push(Buffer.from(new Int16Array(raw).buffer));
}
ff.stdin.end();
await ffDone;

const volume = Math.max(1, Math.min(3, Math.floor(32767 / Math.max(1, peakRaw))));
const rawPcm = Buffer.concat(rawChunks);
const scaled = new Int16Array(rawPcm.length / 2);
const rawView = new Int16Array(rawPcm.buffer, rawPcm.byteOffset, rawPcm.length / 2);
let peakScaled = 0, clipped = 0;
for (let j = 0; j < rawView.length; j++) {
  const v = rawView[j] * volume;
  if (v > 32767 || v < -32768) clipped++;
  scaled[j] = Math.max(-32768, Math.min(32767, v));
  if (Math.abs(scaled[j]) > peakScaled) peakScaled = Math.abs(scaled[j]);
}
const pcm = Buffer.from(scaled.buffer);
writeFileSync(`${outDir}/audio.pcm`, pcm);

/* checkpoints container: "X68C1" + u32le count + per item u32le frame,
   u32le length, zlib(snapshot XOR previous snapshot). Consecutive
   snapshots differ little, so the XOR form is far smaller; the page
   rebuilds them in order. */
{
  const parts = [Buffer.from("X68C1")];
  const head = Buffer.alloc(4); head.writeUInt32LE(checkpoints.length); parts.push(head);
  let prev = null;
  for (const c of checkpoints) {
    const delta = Buffer.alloc(c.snap.length);
    for (let i = 0; i < c.snap.length; i++)
      delta[i] = c.snap[i] ^ (prev && i < prev.length ? prev[i] : 0);
    prev = c.snap;
    const data = deflateSync(delta, { level: 9 });
    const h = Buffer.alloc(8);
    h.writeUInt32LE(c.frame, 0); h.writeUInt32LE(data.length, 4);
    parts.push(h, data);
  }
  writeFileSync(`${outDir}/checkpoints.bin`, Buffer.concat(parts));
}

/* first frame PNG (for the page, before the click) */
{
  const stride = 256 * 4;
  const raw = Buffer.concat(Array.from({ length: 256 }, (_, y) =>
    Buffer.concat([Buffer.from([0]), firstFrame.subarray(y * stride, (y + 1) * stride)])));
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(t), d])) >>> 0);
    return Buffer.concat([len, Buffer.from(t), d, crc]); };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(256, 0); ihdr.writeUInt32BE(256, 4); ihdr[8] = 8; ihdr[9] = 6;
  writeFileSync(`${outDir}/first.png`, Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0))]));
}

const meta = {
  snapshotColdBootFrame: 432,
  frames: play.frames, fps: 60, seconds: play.frames / 60,
  width: 256, height: 256, videoWidth: 512, videoHeight: 512,
  crf: Number(crf), preset,
  sampleRate: x.audio_rate(), channels: 2,
  audioSamples: pcm.length / 4,
  volume, peakRaw, peakScaled, clippedSamples: clipped,
  framesSha256: frameHash.digest("hex"),
  pcmSha256: sha256(pcm), pcmBytes: pcm.length,
  stateBytes: state.length, stateSha256: sha256(state),
  firstFrameSha256: sha256(firstFrame),
  checkpoints: checkpoints.map(c => c.frame),
  provisional: !!play.provisional,
};
writeFileSync(`${outDir}/play-meta.json`, JSON.stringify(meta, null, 1) + "\n");
console.log(JSON.stringify(meta, null, 1));
