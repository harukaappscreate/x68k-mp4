# x68k-mp4 (unofficial)

**A video that you can take over. `deeper.mp4` plays in a video player, and it is a web page, too: change the end of its name to `.html`, open it in a browser, and an X68000 performs the same play again. Press a key at any moment, and from there on you play.** ([日本語](README.ja.md))

![Two pictures side by side. Left, the video: the ship hits a beam and is lost. Right, the same moment in the browser: somebody presses the up key, the ship gets past the beam, and the game goes on](images/demo.gif)

You can try it on [the page](https://harukaappscreate.github.io/x68k-mp4/) without renaming anything.

> An **unofficial hobby project** by one person. It is not connected with, endorsed or sponsored by Sharp. X68000 is a product name of Sharp. No warranty.
> There is **no ROM and no system software of Sharp** in it.

- File: [deeper.mp4](deeper.mp4), 14,176,361 bytes, SHA-256 `072c6e6780d929574070c0597dcf01c3658ca1afb8736921c400556a02aa079f`
- Video: haruka_apps plays the game DEEPER for 2 minutes and 20 seconds. 512 × 512, 60 pictures in a second, H.264 and AAC
- Checked by hand by haruka_apps (December 30, 2026, on a Mac): it plays to the end as a video (QuickTime Player). In Safari: opening the `.html`, playing it, taking over with a key, and going back to the same instant with "Again from where you took over". Other browsers, other players and phones have not been tried by hand yet. What programs checked is in [CHECKED.md](CHECKED.md)

## How to watch, and how to take over

**Watch:** open `deeper.mp4` in a video player.

**Take over:**

1. Save [deeper.mp4](deeper.mp4) from this repository or from the page, and do not edit or convert it.
2. Change `.mp4` to `.html` at the end of its name. On Windows, turn on file name extensions in the Explorer first.
3. Open it in a browser. The title appears, without sound. Click it: the X68000 performs the play.
4. Press one of the keys below, while it plays or while it is paused. The rest is yours.

| Key | What it does |
|---|---|
| Cursor keys | move, and take over |
| Z or Space | button A, and take over |
| X | button B, and take over |

A gamepad and the buttons on the screen take over, too. "Again from where you took over" brings the same moment back, as often as you like. "Back to the video" goes on with the recorded play from there. With the bar you jump to another moment.

**A place to try:** at 1:26, the ship of the video hits a beam and is lost. Take over a second or two before that. It is possible to get past it.

## Should you open such a file?

It is right to be careful. A video player only plays the video. But a file with the name `.html` is a program: **do not do this with a video from somebody you do not know.** What is in this one can be looked at without running it:

```
python3 tools/extract_disk.py deeper.mp4
```

It takes the disk of the X68000 out of the video and compares it with the public one. The page makes no connections, and it gives the browser a rule that refuses them.

**A video that was posted to X or sent with LINE will probably have lost what is inside**, because such services make a new video of it. Give it to others as a file.

## How it works

An MP4 is a row of boxes. A player skips a box with the name `free`: it is empty room. Here a web page is in it, 1.8 MB, with an emulator of the X68000 in WebAssembly, a small start program, a font, the disk with the game, the state of the machine just before the title, and a list: in which 1/60 second which key went down or up. It has 477 lines. The whole play is in this list, because the same machine with the same keys at the same time does the same again.

- A browser that gets the file as `.html` begins to read at the first byte. The 40 bytes before the page become a few letters that the page hides.
- The page ends with the beginning of a comment, `<!--`. So the pictures and the sound are a comment for the browser. `-->` and `--!>` must not be in there. In 12 MB of video that happens by chance: `tools/make_mp4.py` looks for it, and makes the video again with other settings if need be. Here it took several.
- The video was not filmed from a screen. The emulator performed the play, and its 8,400 pictures, each made exactly twice as large, and its sound, three times louder, were encoded. The machine in the file gives the same pictures and the same sound as before the encoding, without one difference.
- When you press a key, the page keeps the state of the machine, lets go of all recorded keys, and hands your key to the game.
- For the bar, the page has the state at every 10 seconds. It begins at the last one before the place that you choose and calculates the rest quickly.

## What it cannot do

- While the page is open, the keys belong to the X68000, also Tab and Enter. The buttons of the page need a mouse or a finger
- The emulator is made for this game. It is not one for X68000 software in general

## Making it again, with your own play

[tools/record.html](https://harukaappscreate.github.io/x68k-mp4/tools/record.html) records a play: you play from the title, at most 2 minutes and 20 seconds, and it saves `play.json`, the list of the keys. To make a video of it, you need the disk of [pyxel-x68k](https://github.com/harukaappscreate/pyxel-x68k) (`src/`), Node.js, Python 3 and ffmpeg.

```
# put your play.json here, then:
node tools/capture_play.mjs out/x68k_wasm.wasm <pyxel-x68k>/src play.json out 33 fast   # the pictures, the sound, the states
python3 tools/make_mp4.py --src <pyxel-x68k>/src                                        # deeper.mp4 and deeper.html
node tools/verify_embedded.mjs deeper.mp4 && node tools/test_page.mjs deeper.mp4 && python3 tools/test_mp4.py deeper.mp4
```

The page takes your play for one by haruka_apps: change `who` and `whoEn` in `tools/page.js`. The recording page itself is made with `python3 tools/make_record.py --src <pyxel-x68k>/src`. The emulator is there already, `out/x68k_wasm.wasm`. With Rust you can make it from `crates/`: `cargo build -p x68k-wasm --profile wasm --target wasm32-unknown-unknown`.

[CHECKED.md](CHECKED.md) says what was checked, and what was not. It was not compared with a real X68000.

## How AI was used

haruka_apps asked an AI (Claude) for ideas, chose this one, played the play that is in the video, and decides about publishing. AIs wrote the tools and the page and did the measuring: one made the video and the page in it, and Claude checked them and wrote the tool that takes the disk out and the page of the project. The game, its music and the emulator are from earlier works of haruka_apps, made with the help of AI, too, and the voice comes from a voice made with AI: [THIRD_PARTY.md](THIRD_PARTY.md).

## Earlier work of this kind

[beheader](https://github.com/p2r3/beheader) by p2r3 makes files that are a picture, a video and a web page at once. [Playable Quotes for Game Boy](https://tenmile.quote.games) by Joël Franusic and Adam Smith are pictures of a game that perform a recorded moment and then let you play it. The players of [TASVideos](https://tasvideos.org) have long kept whole plays as lists of keys. No code was taken from them. [THIRD_PARTY.md](THIRD_PARTY.md) names more.

[x68k-png](https://github.com/harukaappscreate/x68k-png), [dos-png](https://github.com/harukaappscreate/dos-png), [x68k-mp3](https://github.com/harukaappscreate/x68k-mp3) and [x68k-glb](https://github.com/harukaappscreate/x68k-glb) by the same author do this with pictures, a song and a 3D model.

## License

What was written for this project, the video too, is under the [MIT license](LICENSE). The font is in the public domain. [THIRD_PARTY.md](THIRD_PARTY.md) names what comes from others.
