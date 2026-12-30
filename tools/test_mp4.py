#!/usr/bin/env python3
"""Structural check of deeper.mp4 with a second, independent parser
(written here, not ffmpeg): box order, track/sample tables, every
sample's offset and size inside the file, durations. Optionally also
compares ffmpeg's decoded picture/sound hashes (framemd5) of the plain
MP4 before the HTML was inserted with the finished file, so the
insertion is shown not to change what decodes.

Usage: python3 tools/test_mp4.py [deeper.mp4] [--plain out/plain.mp4]"""
import argparse
import hashlib
import json
import struct
import subprocess
import sys
from pathlib import Path


def boxes(buf, start=0, end=None):
    end = len(buf) if end is None else end
    pos = start
    while pos + 8 <= end:
        size = struct.unpack(">I", buf[pos:pos + 4])[0]
        typ = buf[pos + 4:pos + 8].decode("latin1")
        header = 8
        if size == 1:
            size = struct.unpack(">Q", buf[pos + 8:pos + 16])[0]
            header = 16
        elif size == 0:
            size = end - pos
        assert header <= size and pos + size <= end, (typ, pos, size)
        yield typ, pos, size, header
        pos += size
    assert pos == end, (pos, end)


def find(buf, path, start=0, end=None):
    """Yield (pos, size, header) for boxes matching a path like moov/trak."""
    parts = path.split("/")
    def walk(start, end, depth):
        for typ, pos, size, header in boxes(buf, start, end):
            if typ == parts[depth]:
                if depth == len(parts) - 1:
                    yield pos, size, header
                else:
                    yield from walk(pos + header, pos + size, depth + 1)
    yield from walk(start, len(buf) if end is None else end, 0)


def u32(buf, pos):
    return struct.unpack(">I", buf[pos:pos + 4])[0]


def track_info(buf, trak_pos, trak_size, trak_header):
    end = trak_pos + trak_size
    info = {}
    for pos, size, header in find(buf, "mdia/mdhd", trak_pos + trak_header, end):
        version = buf[pos + header]
        if version == 1:
            info["timescale"] = u32(buf, pos + header + 20)
            info["duration"] = struct.unpack(">Q", buf[pos + header + 24:pos + header + 32])[0]
        else:
            info["timescale"] = u32(buf, pos + header + 12)
            info["duration"] = u32(buf, pos + header + 16)
    for pos, size, header in find(buf, "mdia/hdlr", trak_pos + trak_header, end):
        info["handler"] = buf[pos + header + 8:pos + header + 12].decode("latin1")
    stbl = list(find(buf, "mdia/minf/stbl", trak_pos + trak_header, end))[0]
    spos, ssize, sheader = stbl
    send = spos + ssize
    # sample sizes
    sizes = []
    for pos, size, header in find(buf, "stsz", spos + sheader, send):
        sample_size = u32(buf, pos + header + 4)
        count = u32(buf, pos + header + 8)
        if sample_size:
            sizes = [sample_size] * count
        else:
            sizes = [u32(buf, pos + header + 12 + 4 * i) for i in range(count)]
    # chunk offsets
    offsets = []
    for typ in ("stco", "co64"):
        for pos, size, header in find(buf, typ, spos + sheader, send):
            count = u32(buf, pos + header + 4)
            width = 4 if typ == "stco" else 8
            fmt = ">I" if width == 4 else ">Q"
            offsets = [struct.unpack(fmt, buf[pos + header + 8 + width * i:
                                              pos + header + 8 + width * (i + 1)])[0]
                       for i in range(count)]
    # samples per chunk
    stsc = []
    for pos, size, header in find(buf, "stsc", spos + sheader, send):
        count = u32(buf, pos + header + 4)
        for i in range(count):
            base = pos + header + 8 + 12 * i
            stsc.append((u32(buf, base), u32(buf, base + 4), u32(buf, base + 8)))
    # walk samples
    sample_index = 0
    total_bytes = 0
    for chunk_index, chunk_offset in enumerate(offsets, start=1):
        per_chunk = None
        for first_chunk, samples_per_chunk, _ in stsc:
            if first_chunk <= chunk_index:
                per_chunk = samples_per_chunk
        assert per_chunk, (chunk_index, stsc)
        pos = chunk_offset
        for _ in range(min(per_chunk, len(sizes) - sample_index)):
            assert sample_index < len(sizes), "more samples in chunks than in stsz"
            sz = sizes[sample_index]
            assert 0 <= pos and pos + sz <= len(buf), \
                f"sample {sample_index} at {pos}+{sz} outside file {len(buf)}"
            pos += sz
            total_bytes += sz
            sample_index += 1
    assert sample_index == len(sizes), (sample_index, len(sizes))
    info.update(samples=len(sizes), chunks=len(offsets), sampleBytes=total_bytes)
    if info.get("timescale"):
        info["seconds"] = info["duration"] / info["timescale"]
    return info


def framemd5(path):
    out = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path),
         "-map", "0:v", "-map", "0:a", "-f", "framemd5", "-"],
        check=True, capture_output=True, text=True).stdout
    lines = [l for l in out.splitlines() if l and not l.startswith("#")]
    return lines, hashlib.sha256("\n".join(lines).encode()).hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mp4", nargs="?", default="deeper.mp4")
    ap.add_argument("--plain", default=None,
                    help="plain MP4 before HTML insertion, for decode comparison")
    args = ap.parse_args()
    buf = Path(args.mp4).read_bytes()
    top = [(t, s) for t, _, s, _ in boxes(buf)]
    types = [t for t, _ in top]
    assert types[0] == "ftyp" and types[1] == "free", types
    assert types.index("moov") < types.index("mdat"), types
    tracks = [track_info(buf, pos, size, header)
              for pos, size, header in find(buf, "moov/trak")]
    assert len(tracks) == 2, tracks
    result = {"file": args.mp4, "bytes": len(buf),
              "sha256": hashlib.sha256(buf).hexdigest(),
              "boxes": top, "tracks": tracks}
    lines, digest = framemd5(args.mp4)
    result["ffmpegDecode"] = {"frames": len(lines), "framemd5Sha256": digest}
    if args.plain:
        plines, pdigest = framemd5(args.plain)
        assert lines == plines, "decoded picture/sound changed by HTML insertion"
        result["plainDecode"] = {"frames": len(plines),
                                 "framemd5Sha256": pdigest,
                                 "identicalToFinished": True}
    print(json.dumps(result, indent=1))


if __name__ == "__main__":
    main()
