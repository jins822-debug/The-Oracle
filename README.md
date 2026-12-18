# The Oracle — A fortune shop where you are the data being read

**Shengji (Ginny) Jin** · Final project, 2026

The Oracle is an offline AI fortune-telling shop that runs on a Raspberry Pi 5. A visitor rings a desk bell, then chooses from a menu: a palm reading, a face reading, or both. Through a camera the machine reads the hand and the face, gives a few small orders (make a fist, swear on two fingers, smile, tilt your head), and records whether the visitor obeys or refuses. A local language model turns these measurements into a reading with a prediction, and a thermal printer issues it as a shopping receipt. The receipt tears in two: the visitor keeps the top half and leaves the bottom half, with a written wish, as payment. Nothing goes online; all images are processed on the device.

The Oracle 是一台运行在树莓派 5 上的离线 AI 算命小店。观众按响桌铃进店，从菜单上选择看手相、看面相或两样都做。机器通过摄像头读取手和脸，下几道小指令（握拳、发誓、微笑、歪头），记下观众是照做还是拒绝。本地语言模型根据这些测量写出一段带预言的解读，热敏打印机把它印成一张购物小票。小票撕成两半：上半张观众带走，下半张写下一个愿望留给机器，作为付款。全程不联网，所有图像只在设备上处理。

---

## Hardware · 硬件

| Part | Notes |
|---|---|
| Raspberry Pi 5 (16 GB) | with the official Active Cooler |
| 10.1-inch touchscreen | 1024 × 600, HDMI + USB touch |
| USB webcam | 1280 × 720 |
| 80 mm thermal receipt printer | ESC/POS over USB (shows up as `/dev/usb/lp0`) |
| Power | official 27 W (5 V 5 A) USB-C supply recommended |

## AI models and software · AI 模型与软件

| Part | Role |
|---|---|
| **Qwen2.5 1.5B**, via **Ollama** | writes each visitor's reading, on the Pi, offline |
| **MediaPipe Hands** + **Face Mesh** | track 21 hand points and 468 face points live, in the browser, offline (bundled in `lib/`) |
| Chromium (kiosk mode) | shows the shop full screen |
| Python 3 (standard library only) | `serve.py`: local server, talks to Ollama, sends the receipt to the printer |

---

## Files · 文件

```
the-oracle/
├── index.html          the page: shop front, counter (mirror + ticket), goodbye
├── style.css           the look
├── app.js              the visit: menu, palm reading + gestures, face reading + orders,
│                       writing ceremony, sounds, printing
├── receipt.js          draws the receipt (logo, shopping list, Nutrition Facts, annotated
│                       hand and face, reading, verdict, wish slip) and turns it into ESC/POS
├── serve.py            local server (port 8010): asks the local model, prints, saves pictures
├── logo.svg            the crystal-ball logo
├── fonts/              Cinzel, Cormorant Garamond, Jost (open fonts, SIL OFL)
├── lib/                MediaPipe Hands and Face Mesh (Apache 2.0), so it runs offline
├── art/                optional pictures (sun, moon, stars, crystal ball, bell sound) — see art/README.txt
├── start-see.sh        starts the server and opens the page full screen on the Pi
├── install-desktop.sh  adds "The Oracle" to the Pi's menu
├── the-oracle.desktop  the menu entry
├── icon.png            its icon
└── docs/
    ├── screenshots/    every screen of one real visit, taken on the Pi
    ├── receipts/       receipts as printed
    └── the-oracle-logo-white.png
```

---

## Run it · 运行

### On a Mac or laptop (no printer) · 在电脑上试

```bash
cd the-oracle
python3 serve.py
```
Open **http://localhost:8010** in Chrome and allow the camera. Without a printer, the receipt is shown on screen. Without Ollama, a built-in fallback text is used.

### On the Raspberry Pi · 在树莓派上

One time · 只需一次:
```bash
# the local model
curl -fsSL https://ollama.com/install.sh | sh
ollama pull qwen2.5:1.5b

# let the page use the printer without sudo
echo 'SUBSYSTEM=="usbmisc", KERNEL=="lp*", MODE="0666"' | sudo tee /etc/udev/rules.d/99-receipt-printer.rules
sudo udevadm control --reload && sudo udevadm trigger

# screenshots of the screen (optional)
sudo apt install -y grim

# put "The Oracle" in the menu (Games)
chmod +x start-see.sh install-desktop.sh && ./install-desktop.sh
```

Start · 启动: menu → **Games** → **The Oracle**, or `./start-see.sh`
Leave · 退出: tap **✕ Desktop** (top right) twice.

---

## How a visit works · 流程

1. **Shop front** — OPEN sign, the menu, a desk bell. Ring it to come in.
2. **Item 01 · Palm Reading** — take it or skip it. Hold an open hand still for 3 seconds; then two dares drawn at random (fist, swear, point at the guilty, wave goodbye).
3. **Item 02 · Face Reading** — the Oracle says hello when a face appears, then: hold my gaze, smile, stop smiling, and one of tilt-your-head / say "ahh". At least one of the two items must be taken.
4. **The writing** — a crystal ball with the wizard's back fading behind it; the ticket keeps typing what was measured and a first glimpse of the reading (swipe it to read back). The hand reading is already being written while the visitor does the face, to shorten the wait.
5. **Print** — the receipt comes out; the goodbye page explains how to tear it and leave a wish.

## Things to tune · 可以调的数 (top of `app.js`, `CONFIG`)

| Name | What it does |
|---|---|
| `holdMs`, `stillness` | how long and how still the open hand must be |
| `minHand`, `minFace` | how close the hand / face must come |
| `smileUp`, `tiltDeg`, `gape` | what counts as a smile, a tilt, an "ahh" |
| `gestures` | how many hand dares per visit |
| `readMs`, `readPerChar`, `graceMs` | how long each remark stays on screen, and the moment to read a request |
| `idleMs`, `byeMs` | when an abandoned visit resets, how long the goodbye page stays |
| `sound`, `volume` | sounds on/off and loudness |
| `showEyes` | `true` prints the face without the black bar over the eyes |

In `serve.py`: `ORACLE_MODEL` (which Ollama model), `ORACLE_THREADS` (processor cores for the model; 3 leaves one for the screen).

## Notes · 说明

- **Privacy.** Camera pictures stay on the device. `last_scan.json` keeps the numbers and the words of the last visit; the folder `saved/` keeps only the last 3 receipts and screens and deletes older ones.
- **The palm lines** A/B/C are drawn where a palm reader would look for them, from the hand's skeleton; they are not detected from the skin. **The three courts** (I/II/III) are real proportions measured on the face.
- **Sounds** are synthesised in the page (no audio files).
- **Speed.** On the Pi each part of the reading takes about 10–25 s. Keep the Pi cool and on a 5 A supply; under-voltage slows the model down.

---

*Code co-authored by Ginny (Shengji Jin) and Claude (Anthropic). Tracking: MediaPipe (Apache 2.0). Fonts: Cinzel, Cormorant Garamond, Jost (SIL Open Font License). Local model: Qwen2.5 (Apache 2.0) via Ollama.*
