# What was checked, and what was not

Checked on 2026-12-30, by programs in Node.js, Python, Rust, ffmpeg and Chrome for Linux, and by the author by hand in QuickTime Player and Safari on a Mac: see the end.

`deeper.mp4` = `deeper.html`: 14,176,361 bytes, SHA-256 `072c6e6780d929574070c0597dcf01c3658ca1afb8736921c400556a02aa079f`

The play is by haruka_apps, recorded with `tools/record.html`: `play.json`, 8,400 frames of 1/60 second, 477 keys down or up.

## Checked

| What | How | Result |
|---|---|---|
| The video is the play of the X68000 | `node tools/verify_embedded.mjs deeper.mp4` takes the emulator, the disk, the state and the list of keys out of the MP4 and runs them for 8,400 frames | The SHA-256 of all pictures (`5bf2bd8a…`) and of all sound (`c3b6c728…`, three times louder) are those of the pictures and the sound that were encoded |
| The source in `crates/` is that emulator | The source was built for Linux and ran the same 8,400 frames | The same two SHA-256. The WebAssembly itself was not built again: its compiler could not be loaded here |
| The MP4 shows the same | 23 pictures from the 14 seconds after 1:20, decoded with ffmpeg and compared with those of the emulator | They are the same moments, not one frame early or late. H.264 loses a little: 28 to 39 dB PSNR |
| The structure of the file | `python3 tools/test_mp4.py deeper.mp4` walks through the boxes and all samples; ffmpeg decodes everything | ftyp 32, free 1,769,996 with the page, moov 221,688, mdat 12,184,645 bytes. 8,400 pictures, 140.0 seconds of H.264 (High) and AAC. No sample lies outside the file |
| The page in the box changes nothing in the video | `tools/test_mp4.py --plain`, with a copy of the video that has no page in it | All 14,963 decoded pieces of picture and sound are the same |
| For a browser the video is a comment | `tools/make_mp4.py` and `tools/verify_embedded.mjs` | No `-->` and no `--!>` in the 12.4 MB behind the page. With several other settings there was one, so the video was encoded again. No `<` and no `&` in the 40 bytes before it |
| Taking over | `tools/verify_embedded.mjs`, at frames 900, 2700 and 4500 | No recorded key stays down. With a key held, the game goes another way. "Again" gives the same as before |
| Jumping | The same tool, to frames 3333 and 8399 | The same picture as without a jump, and the same 600 frames after it |
| Buttons, bar, gamepad | `node tools/test_page.mjs deeper.mp4`, with a page and a gamepad that are imitated | A button of the gamepad takes over, also during a pause. Ctrl, Cmd and Alt with a key do nothing to the game |
| In a real browser, opened as a file | Chrome for Linux, `file://…/deeper.html`, by a test program (Puppeteer) | Ready after 1 second, the title first, no sound, no strange letters. After the click, 12 seconds of sound were compared with the MP4: no gap, no shift, correlation 0.998. The page draws 60 times in a second |
| Taking over there | In the same Chrome, with the left arrow, then "Again" twice, "Back to the video", and the bar | All of them work. A jump to 1:23 took less than 0.1 seconds. By touch, in the sizes of two phones and a tablet, button A takes over, too |
| No connections | In the same Chrome, a fetch, a picture and a WebSocket to an outside address were tried from inside the page | All three were refused. The page asked for nothing but itself |
| The disk in the video is the public one | `tools/extract_disk.py deeper.mp4`, which runs nothing in it | `DEEPER-VOICE.XDF` of [pyxel-x68k](https://github.com/harukaappscreate/pyxel-x68k), the same SHA-256. The start program and the font are the same as in [x68k-mp3](https://github.com/harukaappscreate/x68k-mp3), too |
| The ship can be saved at 1:26 | A program tried about 700 ways to press the arrows, from one of five moments between 1:23.5 and 1:25.2 | At least 80 of them get past the beam and into the next scene. The one in `images/demo.gif` begins with the up arrow at 1:25.2. It was found by that program, not by a person |
| The recording page | `tools/record.html` in the same Chrome | It records, and saves `play.json`. The play in the video was recorded with it, too |
| The page of the project | Chrome for Linux, at the width of a desktop and of a phone, in English and Japanese | The video plays there. The button changes `.mp4` to `.html`. "Go to 1:22" stops at 1:22, and with the up arrow in time the ship got past the beam. Nothing is wider than the screen |

## What was found on the way

- The state of the machine first had no record of where in the 1/60 second it was. So after a jump the play went another way after some hundred frames. Now the state has it (`crates/x68k-wasm/src/lib.rs`).
- While the page is open, Tab and Enter go to the X68000. The buttons of the page cannot be reached with the keyboard. This is still so.

## Not checked

- This file by hand in Chrome. Firefox and Edge have not opened it at all.
- Other video players than QuickTime Player: VLC, those of Windows, a phone. One that does not skip a `free` box of 1.8 MB may refuse the file.
- The sound of the video by ear, in QuickTime Player and in Safari: nothing was noted about it.
- Phones by hand, and renaming the file there. Renaming on Windows. A real gamepad.
- Whether X, LINE or another service really loses what is inside: that is expected, but was not tried.
- A real X68000: nothing here was compared with one.

## Checked by hand (author)

| Date | Player / browser and OS | Played / opened? | Sound? | Takeover / keys / touch? | Notes |
|---|---|---|---|---|---|
| 2026-12-30 | QuickTime Player, Mac | Played to the end as a video |  |  |  |
| 2026-12-30 | Safari, Mac | Opened as `.html`, played |  | Took over with a key; "Again from where you took over" went back to the same instant |  |
