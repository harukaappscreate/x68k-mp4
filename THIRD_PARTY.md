# What comes from others

| What | Where | License |
|---|---|---|
| The behaviour of the chips and the tables of the YM2151, which this emulator follows | [esp32-x68k](https://github.com/harukaappscreate/esp32-x68k) by haruka_apps | MIT |
| DEEPER, the game inside, in the version that speaks | [esp32-x68k](https://github.com/harukaappscreate/esp32-x68k/tree/main/games/deeper) by haruka_apps, speaking version from [pyxel-x68k](https://github.com/harukaappscreate/pyxel-x68k) | MIT |
| `bios.bin`, the small start program | [retro-disk-525](https://github.com/harukaappscreate/retro-disk-525) by haruka_apps | MIT |
| Font for the character memory | [Shinonome font](http://openlab.ring.gr.jp/efont/) of the Electronic Font Open Laboratory: `shnmk16.bdf` and `shnm8x16r.bdf`, arranged by `tools/make_cgrom.py` of [esp32-x68k](https://github.com/harukaappscreate/esp32-x68k). It is **not** the character ROM of Sharp | public domain, as far as the law allows |
| The voice: numbers calculated from the voice table of [Pyxel Annai](https://github.com/harukaappscreate/pyxel-annai) | Voice: a fictional voice made with AI ([VoxCPM2](https://github.com/OpenBMB/VoxCPM) by OpenBMB, Apache-2.0). No recording is in here | MIT, same author |
| Lengths and pitches of the two sentences, which began with those of Pyxel Annai | learned from HTS Voice "Mei" ((c) 2009-2013 Nagoya Institute of Technology, Department of Computer Science, released by the MMDAgent Project Team), and then changed | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) |

Also inside the file, written for this project (MIT, see
[LICENSE](LICENSE)): the page script (`tools/page.js`, `tools/head.html`),
the recording page (`tools/record.html`, from `tools/record.js` and
`tools/record_head.html`), the capture, builder and checking tools
(`tools/capture_play.mjs`, `tools/make_mp4.py`, `tools/make_record.py`,
`tools/verify_embedded.mjs`, `tools/test_mp4.py`, `tools/test_page.mjs`,
`tools/core.mjs`, `tools/extract_disk.py`), the
snapshot format and the WASM wrapper (`crates/x68k-wasm`,
`crates/x68k-core/src/snapshot.rs`), a snapshot of the machine just
before the title screen and checkpoint snapshots every 10 seconds,
taken by running the game above, the recorded inputs (`play.json`),
and the video and audio, which are that same run's pictures and sound
encoded with ffmpeg (H.264 and AAC). The emulator core in
`crates/m68k` and `crates/x68k-core` is copied from esp32-x68k (MIT,
same author) with additions only (the snapshot format and the WASM
wrapper named above), by way of
[x68k-png](https://github.com/harukaappscreate/x68k-png) and
[x68k-mp3](https://github.com/harukaappscreate/x68k-mp3), whose page
this one is adapted from.

Used for building and tests only, not inside the file: Rust/cargo,
Node.js, Python 3, ffmpeg (with x264), and Chrome with Puppeteer.

## Thanks to earlier work

No code was taken from these. They showed that one file can be two
things at once, that a moment of a game can be quoted and played, and
that a play can be stored as inputs alone and performed again. This
project follows them.

- **beheader** by p2r3 — <https://github.com/p2r3/beheader> — a tool
  that makes one file of a picture, a video, a web page and more: the
  end of its name decides what it is. The web page is in a box of the
  MP4 that players skip, as it is here. It was found when this project
  was checked for publishing. Its license is GPL-3.0; nothing of it is
  in here.
- **Dope OS** by ProgrammingAllar — <https://os.allar.lol/> — a PNG
  (and a GIF) picture of Doom that is also a web page: rename it to
  `.html` and a small Linux system, in a virtual machine of the
  author's own, starts in the browser, with Doom in it.
- **Playable Quotes for Game Boy** (Tenmile) by Joël Franusic and Adam
  Smith — <https://tenmile.quote.games> and
  <https://joel.franusic.com/playable_quotes_for_game_boy> — a PNG
  screenshot of a Game Boy game with a save state, a sliced ROM and a
  list of timed actions hidden in the picture; their player page reads
  the PNG, replays the recorded moment, and lets you play it. (The
  paper about it, *Playable Quotes for Game Boy Games*, FDG 2023, is
  by Joël Franusic, Kathleen Tuite and Adam M. Smith.)
- **TAS movie files** — the input recordings of tool-assisted
  speedruns. A BizHawk `.bk2` movie, for example, is a zip holding a
  header and an input log with one line per frame of button presses
  (<https://tasvideos.org/Bizhawk/BK2Format>); the emulator feeds the
  presses back and the same play happens again. `play.json` here is
  the same idea in a smaller form: frame, key, pressed or released.
- The earlier works named in
  [x68k-png](https://github.com/harukaappscreate/x68k-png)'s
  THIRD_PARTY.md and
  [x68k-mp3](https://github.com/harukaappscreate/x68k-mp3)'s
  THIRD_PARTY.md: SPC files, PoC||GTFO 0x09, the death
  cards in MidBoss, PICO-8 cartridges and the creature pictures in
  Spore Creature Creator.

## Names

X68000 is a product name of Sharp. It is only used here to say what this
program is for. This is an unofficial hobby project, not connected with,
endorsed or sponsored by Sharp. No warranty.
