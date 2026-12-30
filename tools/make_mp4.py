#!/usr/bin/env python3
"""Build deeper.mp4: a playable video that is also a web page.

Layout: ftyp -> free (the HTML page) -> moov -> mdat.
The HTML page holds the X68000 emulator (WASM), the small start program,
the font, the DEEPER disk, a snapshot just before the title screen, the
recorded play (play.json) and a checkpoint snapshot every 10 seconds,
compressed and base85-encoded. The HTML ends with an unterminated
comment opener, so every byte after it (moov and mdat) sits inside an
HTML comment when the file is renamed to .html. That only works if the
bytes after the opener never contain a comment terminator ("-->" or
"--!>"), so the whole tail is scanned; if one is found, the video is
re-encoded with different settings and scanned again.

Inserting the free box moves mdat, so every stco/co64 chunk offset in
moov is shifted by the size change before mdat.

The video and audio are the emulator's own output, captured by
tools/capture_play.mjs replaying play.json. Nothing is added.
"""
import argparse
import json
import struct
import subprocess
import sys
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent

# Same alphabet generation as page.js (kept in sync by the tests).
B85 = "".join(chr(c) for c in range(33, 127) if c not in (34, 39, 60, 62, 92))[:85]


def b85encode(data: bytes) -> str:
    out = []
    for i in range(0, len(data), 4):
        chunk = data[i:i + 4]
        v = int.from_bytes(chunk.ljust(4, b"\0"), "big")
        chars = []
        for _ in range(5):
            chars.append(B85[v % 85])
            v //= 85
        out.append("".join(reversed(chars))[:len(chunk) + 1])
    return "".join(out)


def container(wasm, bios, cgrom, disk):
    parts = [wasm, bios, cgrom, disk]
    return b"X68P1" + b"".join(struct.pack("<I", len(p)) for p in parts) + b"".join(parts)


def build_html(src: Path, out: Path, play_path: Path, meta: dict) -> bytes:
    static = container((out / "x68k_wasm.wasm").read_bytes(),
                       (src / "bios.bin").read_bytes(),
                       (src / "cgrom.dat").read_bytes(),
                       (src / "DEEPER-VOICE.XDF").read_bytes())
    page = (HERE / "page.js").read_text()
    repl = {
        "__STATIC_B85__": b85encode(zlib.compress(static, 9)),
        "__STATE_B85__": b85encode(zlib.compress((out / "state.bin").read_bytes(), 9)),
        "__PLAY_B85__": b85encode(zlib.compress(play_path.read_bytes(), 9)),
        "__CHECKPOINTS_B85__": b85encode((out / "checkpoints.bin").read_bytes()),
        "__FIRST_B85__": b85encode((out / "title.png").read_bytes()),
        "__FRAMES__": str(meta["frames"]),
        "__VOLUME__": str(meta["volume"]),
        "__FRAMES_SHA256__": meta["framesSha256"],
        "__PCM_SHA256__": meta["pcmSha256"],
    }
    for token, value in repl.items():
        assert token in page, token
        page = page.replace(token, value)
    assert "</scr" + "ipt" not in page
    html = ((HERE / "head.html").read_text()
            + "<script>\n" + page + "\n</script>\n<!--\n").encode("utf-8")
    bad = terminator_at(html, 0)
    assert bad < 0, f"comment terminator inside HTML at {bad}"
    return html


def terminator_at(blob: bytes, start: int) -> int:
    for i in range(start, len(blob) - 2):
        if blob[i:i + 2] == b"--" and (blob[i + 2:i + 3] == b">"
                                        or blob[i + 2:i + 4] == b"!>"):
            return i
    return -1


def mux_plain(out: Path, meta: dict, audio_bitrate: str) -> bytes:
    """video.mp4 (H.264) + audio.pcm (AAC) -> plain MP4, moov before mdat."""
    dest = out / "plain.mp4"
    cmd = ["ffmpeg", "-v", "error", "-y",
           "-i", str(out / "video.mp4"),
           "-f", "s16le", "-ar", str(meta["sampleRate"]), "-ac", "2",
           "-i", str(out / "audio.pcm"),
           "-map", "0:v", "-map", "1:a",
           "-c:v", "copy", "-c:a", "aac", "-b:a", audio_bitrate,
           "-metadata", "title=DEEPER", "-metadata", "artist=haruka_apps",
           "-movflags", "+faststart", str(dest)]
    subprocess.run(cmd, check=True)
    return dest.read_bytes()


def top_boxes(blob: bytes):
    boxes = []
    pos = 0
    while pos + 8 <= len(blob):
        size = struct.unpack(">I", blob[pos:pos + 4])[0]
        typ = blob[pos + 4:pos + 8]
        header = 8
        if size == 1:
            size = struct.unpack(">Q", blob[pos + 8:pos + 16])[0]
            header = 16
        elif size == 0:
            size = len(blob) - pos
        if size < header or pos + size > len(blob):
            raise ValueError(f"bad box {typ} at {pos} size {size}")
        boxes.append((typ, pos, size, header))
        pos += size
    if pos != len(blob):
        raise ValueError("trailing bytes after last box")
    return boxes


def shift_chunk_offsets(moov: bytearray, delta: int) -> int:
    """Add delta to every stco/co64 entry inside moov. Returns count."""
    count = 0
    pos = 0
    while True:
        i = moov.find(b"stco", pos)
        j = moov.find(b"co64", pos)
        cand = [x for x in (i, j) if x >= 0]
        if not cand:
            return count
        at = min(cand)
        typ = bytes(moov[at:at + 4])
        size = struct.unpack(">I", moov[at - 4:at])[0]
        # version/flags (4) + entry_count (4), then entries
        entries = struct.unpack(">I", moov[at + 8:at + 12])[0]
        width = 4 if typ == b"stco" else 8
        fmt = ">I" if width == 4 else ">Q"
        assert at - 4 + size == at + 12 + entries * width, (typ, size, entries)
        for k in range(entries):
            off = at + 12 + k * width
            value = struct.unpack(fmt, moov[off:off + width])[0] + delta
            moov[off:off + width] = struct.pack(fmt, value)
            count += 1
        pos = at + 12 + entries * width


def insert_free(plain: bytes, html: bytes) -> bytes:
    boxes = top_boxes(plain)
    types = [t for t, _, _, _ in boxes]
    assert types[0] == b"ftyp", types
    assert b"moov" in types and b"mdat" in types, types
    assert types.index(b"moov") < types.index(b"mdat"), types
    free = struct.pack(">I", len(html) + 8) + b"free" + html
    out = bytearray()
    mdat_pos = boxes[types.index(b"mdat")][1]
    # mdat moves by our free box minus ffmpeg's own free boxes before
    # mdat, which are dropped. (ffmpeg puts its free box after moov,
    # so this must be worked out before shifting moov's offsets.)
    delta = len(free) - sum(size for typ, pos, size, _ in boxes
                            if typ == b"free" and pos < mdat_pos)
    for typ, pos, size, _ in boxes:
        if typ == b"free" and pos < mdat_pos:
            continue
        chunk = bytearray(plain[pos:pos + size])
        if typ == b"moov":
            n = shift_chunk_offsets(chunk, delta)
            print(f"shifted {n} chunk offsets by {delta}")
        out += chunk
        if typ == b"ftyp":
            out += free
    return bytes(out)


def replace_free(blob: bytes, html: bytes) -> bytes:
    """Swap the HTML in the free box of a finished deeper.mp4, shifting
    stco/co64 by the size change. ftyp, moov (apart from those offsets)
    and mdat are copied byte for byte: the video and audio are not
    re-encoded, or even re-muxed."""
    boxes = top_boxes(blob)
    types = [t for t, _, _, _ in boxes]
    assert types[:3] == [b"ftyp", b"free", b"moov"], types
    assert types.index(b"moov") < types.index(b"mdat"), types
    old_free_size = boxes[1][2]
    free = struct.pack(">I", len(html) + 8) + b"free" + html
    delta = len(free) - old_free_size
    out = bytearray()
    for typ, pos, size, _ in boxes:
        if typ == b"free" and pos == boxes[1][1]:
            out += free
            continue
        chunk = bytearray(blob[pos:pos + size])
        if typ == b"moov":
            n = shift_chunk_offsets(chunk, delta)
            print(f"shifted {n} chunk offsets by {delta}")
        out += chunk
    return bytes(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True, help="dir with bios.bin, cgrom.dat, DEEPER-VOICE.XDF")
    ap.add_argument("--play", default=str(ROOT / "play.json"))
    ap.add_argument("--out-dir", default=str(ROOT / "out"))
    ap.add_argument("--dest", default=str(ROOT / "deeper.mp4"))
    ap.add_argument("--replace-page", action="store_true",
                    help="only swap the page in the existing deeper.mp4 "
                         "(no re-encode, no re-mux; stco/co64 shifted)")
    args = ap.parse_args()
    src, out, play_path = Path(args.src), Path(args.out_dir), Path(args.play)

    if args.replace_page:
        meta = json.loads((out / "play-meta.json").read_text())
        html = build_html(src, out, play_path, meta)
        blob = replace_free(Path(args.dest).read_bytes(), html)
        boxes = top_boxes(blob)
        print("boxes:", [(t.decode(), s) for t, _, s, _ in boxes])
        assert [t for t, _, _, _ in boxes][:3] == [b"ftyp", b"free", b"moov"]
        charset_at = blob.find(b'<meta charset="utf-8">')
        assert 0 <= charset_at < 1024, charset_at
        comment_at = blob.find(b"<!--\n")
        assert comment_at > 0
        bad = terminator_at(blob, comment_at + 5)
        print(f"page replaced: total {len(blob)} bytes, html {len(html)}, "
              f"charset at {charset_at}, terminator {bad}")
        assert bad < 0, f"comment terminator in tail at {bad}"
        Path(args.dest).write_bytes(blob)
        Path(str(args.dest).replace(".mp4", ".html")).write_bytes(blob)
        info = {}
        if (out / "mp4-info.json").exists():
            info = json.loads((out / "mp4-info.json").read_text())
        info.update({"bytes": len(blob), "htmlBytes": len(html),
                     "charsetAt": charset_at,
                     "boxes": [[t.decode(), s] for t, _, s, _ in boxes]})
        (out / "mp4-info.json").write_text(json.dumps(info, indent=1) + "\n")
        print("wrote", args.dest, len(blob), "bytes")
        return

    # (crf, preset, audio bitrate); None crf = use the capture already in out/
    attempts = [(None, None, "128k"), (None, None, "160k"), (None, None, "96k"),
                (33, "fast", "128k"), (34, "medium", "128k"), (32, "slow", "128k"),
                (31, "fast", "128k"), (35, "medium", "128k"),
                (33, "slow", "128k"), (36, "medium", "128k"),
                (30, "fast", "128k"), (37, "medium", "128k")]
    for crf, preset, abitrate in attempts:
        if crf is not None:
            print(f"re-capturing at crf {crf} preset {preset} ...", flush=True)
            subprocess.run(["node", str(HERE / "capture_play.mjs"),
                            str(out / "x68k_wasm.wasm"), str(src), str(play_path),
                            str(out), str(crf), preset], check=True,
                           capture_output=True)
        meta = json.loads((out / "play-meta.json").read_text())
        html = build_html(src, out, play_path, meta)
        plain = mux_plain(out, meta, abitrate)
        blob = insert_free(plain, html)
        boxes = top_boxes(blob)
        print("boxes:", [(t.decode(), s) for t, _, s, _ in boxes])
        assert [t for t, _, _, _ in boxes][:3] == [b"ftyp", b"free", b"moov"]
        charset_at = blob.find(b'<meta charset="utf-8">')
        assert 0 <= charset_at < 1024, charset_at
        comment_at = blob.find(b"<!--\n")
        assert comment_at > 0
        bad = terminator_at(blob, comment_at + 5)
        print(f"crf {meta['crf']} preset {meta['preset']} audio {abitrate}: "
              f"total {len(blob)} bytes, html {len(html)}, "
              f"charset at {charset_at}, terminator {bad}")
        if bad < 0:
            Path(args.dest).write_bytes(blob)
            Path(str(args.dest).replace(".mp4", ".html")).write_bytes(blob)
            info = {"bytes": len(blob), "htmlBytes": len(html),
                    "crf": meta["crf"], "preset": meta["preset"],
                    "audioBitrate": abitrate, "charsetAt": charset_at,
                    "boxes": [[t.decode(), s] for t, _, s, _ in boxes]}
            (out / "mp4-info.json").write_text(json.dumps(info, indent=1) + "\n")
            print("wrote", args.dest, len(blob), "bytes")
            return
    sys.exit("every encoder setting produced a comment terminator in the tail")


if __name__ == "__main__":
    main()
