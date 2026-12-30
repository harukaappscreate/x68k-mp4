#!/usr/bin/env python3
"""Build tools/record.html: one file that records a play of DEEPER
from the title screen and saves play.json (inputs only).
Needs out/state.bin and out/title.png from tools/capture_play.mjs
(or the title picture copied into out/)."""
import argparse
import struct
import zlib
from pathlib import Path

from make_mp4 import b85encode, container

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True,
                    help="dir with bios.bin, cgrom.dat, DEEPER-VOICE.XDF")
    ap.add_argument("--out-dir", default=str(ROOT / "out"))
    ap.add_argument("--dest", default=str(HERE / "record.html"))
    args = ap.parse_args()
    src, out = Path(args.src), Path(args.out_dir)
    static = container((out / "x68k_wasm.wasm").read_bytes(),
                       (src / "bios.bin").read_bytes(),
                       (src / "cgrom.dat").read_bytes(),
                       (src / "DEEPER-VOICE.XDF").read_bytes())
    page = (HERE / "record.js").read_text()
    repl = {
        "__STATIC_B85__": b85encode(zlib.compress(static, 9)),
        "__STATE_B85__": b85encode(zlib.compress((out / "state.bin").read_bytes(), 9)),
        "__FIRST_B85__": b85encode((out / "title.png").read_bytes()),
    }
    for token, value in repl.items():
        assert token in page, token
        page = page.replace(token, value)
    assert "</scr" + "ipt" not in page
    html = ("<!DOCTYPE html>\n" + (HERE / "record_head.html").read_text()
            + "<script>\n" + page + "\n</script>\n")
    Path(args.dest).write_text(html)
    print("wrote", args.dest, len(html.encode("utf-8")), "bytes")


if __name__ == "__main__":
    main()
