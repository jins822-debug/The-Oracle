// =====================================================
// The Oracle — a fortune shop
//   A small shop with two things on the menu: a palm reading and a face reading.
//   The visitor is welcomed, chooses what to have read (at least one), plays along
//   with a few requests, waits while the Oracle writes, takes a printed receipt, and is shown out.
//   Tracking: MediaPipe Hands + Face Mesh, running in this page, offline.
// Co-authored by Ginny (Shengji Jin) & Claude (Anthropic)
// =====================================================

const CONFIG = {
  camera: { width: 1280, height: 720 },
  holdMs: 3000,          // how long the open palm must stay still
  stillness: 0.035,      // allowed movement per frame, as a share of hand size
  minHand: 0.42,         // hand must fill this share of the picture height
  minFace: 0.30,         // face must fill this share of the picture height
  smileUp: 1.10,         // mouth this much wider than at rest = a smile
  eyesShut: 0.55,        // eye opening below this share of resting = a blink
  lookAway: 0.13,        // nose this far off-centre (share of face width) = looking away
  tiltDeg: 11,           // head leaning this many degrees = "tilted"
  gape: 0.075,           // lips this far apart (share of face width) = "ahh"
  gestures: 2,           // how many small hand requests after the palm is read (drawn at random from GESTURES)
  idleMs: 45000,         // nobody there for this long: the shop goes back to its front page
  byeMs: 30000,          // how long the goodbye page stays
  readMs: 2600,          // shortest time one of the Oracle's remarks stays on screen (longer lines stay longer)
  readPerChar: 75,       // extra reading time per letter
  graceMs: 1500,         // after a request appears, the visitor gets this long to read it before the machine starts watching
  typeMs: 34,            // typing speed on the ticket (milliseconds per letter)
  showEyes: false,       // false: the printed face has a black bar over the eyes
  sound: true,           // false = a silent shop
  volume: 0.9,           // 0 to 1
  picPx: 248             // printed size of the hand and face pictures, both the same (paper is 576 dots wide)
};

// ---------- DOM ----------
const $ = id => document.getElementById(id);
const video = $("video"), overlay = $("overlay"), octx = overlay.getContext("2d");
const stepEl = $("step"), orderEl = $("order"), noteEl = $("note"), readoutEl = $("readout"), ticketEl = $("ticket");
const progressEl = $("progress"), statusEl = $("status"), fpsEl = $("fps");
const enterBtn = $("enter"), yesBtn = $("yes"), skipBtn = $("skip"), printBtn = $("print"), againBtn = $("again"), nextBtn = $("next");
const labelEl = $("label"), orbEl = $("orb"), chantEl = $("chant"), scrollEl = $("scroll"), swipeEl = $("swipe");
const palmOut = $("palmOut"), faceOut = $("faceOut");

// ---------- state ----------
let stage = "loading";      // loading → cover → intro-palm → palm → intro-face → face → done → bye → cover
let hands = null, faceMesh = null, busy = false;
let M = {};                 // everything the machine measured this round
let H = {};                 // working values for the palm reading
let F = {};                 // working values for the face reading
let did = { palm: false, face: false };   // which of the two readings this visitor took
let palmPic = null, facePic = null;       // annotated black-and-white pictures for the receipt
let reading = null, readingNo = 0;        // what the Oracle wrote, and this visitor's number
let ready = false, armed = false;         // the words are written / the visitor already asked to print
let round = 0;                            // goes up each time the shop resets, so old timers know to stop
let idleAt = performance.now(), byeTimer = 0;
let frames = 0, fpsT = performance.now(), lastLook = 0;

const now = () => performance.now();
const wait = ms => new Promise(r => setTimeout(r, ms));
const pick = arr => arr[Math.floor(Math.random() * arr.length)];
const readTime = text => Math.max(CONFIG.readMs, String(text).length * CONFIG.readPerChar);   // long enough to read a line
const setProgress = p => { progressEl.style.strokeDashoffset = 304.7 * (1 - Math.max(0, Math.min(1, p))); };
function say(order, note) {
  if (orderEl.textContent !== order) { orderEl.textContent = order; orderEl.classList.remove("pop"); void orderEl.offsetWidth; orderEl.classList.add("pop"); }
  noteEl.textContent = note || " ";
}
// The page's look follows the stage: which screen shows, and the colour of the product (palm = warm, face = cold).
function setStage(s) {
  stage = s; idleAt = now();
  document.body.className = { loading: "loading", cover: "cover", bye: "bye", "intro-palm": "intro s-palm", palm: "s-palm", "intro-face": "intro s-face", face: "s-face", done: "done" }[s];
  // The camera picture is only needed while the mirror is on screen. Everywhere else it is paused,
  // so the Pi's processor is free for the local model that writes the reading.
  const mirror = s.startsWith("intro") || s === "palm" || s === "face";
  if (video.srcObject) { if (mirror) { if (video.paused) video.play().catch(() => {}); } else if (!video.paused) video.pause(); }
}

// =====================================================
// 1. Start-up: camera and the two trackers
// =====================================================
async function boot() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: CONFIG.camera.width }, height: { ideal: CONFIG.camera.height } }, audio: false
    });
    video.srcObject = stream;
    await video.play();
  } catch (err) {
    $("coverNote").textContent = "I cannot see. Camera unavailable: " + err.message;
    statusEl.textContent = "No camera";
    return;
  }
  overlay.width = video.videoWidth; overlay.height = video.videoHeight;

  statusEl.textContent = "Loading the hand reader…";
  hands = new Hands({ locateFile: f => "lib/hands/" + f });
  hands.setOptions({ maxNumHands: 1, modelComplexity: 1, minDetectionConfidence: 0.6, minTrackingConfidence: 0.5 });
  hands.onResults(r => onHand(r.multiHandLandmarks && r.multiHandLandmarks[0], r.multiHandedness && r.multiHandedness[0]));
  await hands.initialize();

  statusEl.textContent = "Loading the face reader…";
  faceMesh = new FaceMesh({ locateFile: f => "lib/face_mesh/" + f });
  faceMesh.setOptions({ maxNumFaces: 1, refineLandmarks: false, minDetectionConfidence: 0.6, minTrackingConfidence: 0.5 });
  faceMesh.onResults(r => onFace(r.multiFaceLandmarks && r.multiFaceLandmarks[0]));
  await faceMesh.initialize();

  statusEl.textContent = "Camera " + video.videoWidth + "×" + video.videoHeight + " · trackers ready";
  enterBtn.disabled = false; $("bellText").textContent = "Ring the bell";
  $("coverNote").textContent = " ";
  toCover();
  requestAnimationFrame(tick);
  setInterval(watchIdle, 1000);
}

async function tick() {
  requestAnimationFrame(tick);
  if (busy || video.readyState < 2 || ORACLE.faking) return;
  if (stage !== "palm" && stage !== "face") { octx.clearRect(0, 0, overlay.width, overlay.height); return; }
  // During the face reading the local model is already writing about the hand. Looking at the face 12 times a second
  // is plenty (about 9 times a second), and it leaves the Pi's processor to the model, so the words come sooner.
  if (stage === "face" && now() - lastLook < 110) return;
  lastLook = now();
  busy = true;
  try {
    if (stage === "palm") await hands.send({ image: video });
    else await faceMesh.send({ image: video });
  } catch (e) { console.warn(e); }
  busy = false;
  frames++;
  if (now() - fpsT > 2000) { fpsEl.textContent = (frames / ((now() - fpsT) / 1000)).toFixed(0) + " fps"; frames = 0; fpsT = now(); }
}

// If the visitor walks away in the middle, the shop tidies up by itself.
function watchIdle() {
  const quiet = now() - idleAt;
  if (["intro-palm", "palm"].includes(stage) && quiet > CONFIG.idleMs) toCover();
  if (["intro-face", "face"].includes(stage) && quiet > CONFIG.idleMs) did.palm ? finish() : toCover();
  if (stage === "done" && ready && !armed && quiet > CONFIG.idleMs * 2) toCover();
}

// =====================================================
// 2. The shop front, and the two products on the menu
// =====================================================
function toCover() {
  round++; clearTimeout(byeTimer); SOUND.hum(false);
  M = {}; H = {}; F = {}; did = { palm: false, face: false };
  palmPic = facePic = null; reading = null; ready = armed = false;
  setProgress(0); readoutEl.innerHTML = ""; ticketEl.hidden = true; labelEl.hidden = true; orbEl.hidden = true; swipeEl.hidden = true;
  orbEl.className = "orb";
  for (const b of [yesBtn, skipBtn, printBtn, againBtn]) { b.hidden = true; b.disabled = false; b.classList.remove("ready"); }
  printBtn.textContent = "Print my receipt";
  setStage("cover");
}

const PRODUCTS = {
  palm: {
    no: "ITEM 01 OF 02", name: "Palm Reading", price: "1 HAND, BRIEFLY",
    line: "Your hand has been talking about you for years. I am the first to listen.",
    list: ["Three lines read: heart, head, life", "A few small dares for your fingers", "About twenty seconds of your nerve"],
    yes: "Offer my hand", skip: "Not this item"
  },
  face: {
    no: "ITEM 02 OF 02", name: "Face Reading", price: "1 FACE, WITHHELD",
    line: "Your face says what your mouth would rather not. Let it finish the sentence.",
    list: ["Three courts measured: brow, nose, chin", "A few polite requests. You may refuse.", "Your eyes are never printed"],
    yes: "Show my face", skip: "Not this item"
  }
};

// The label of one product: what it is, what it costs, and "do it" or "skip it".
function intro(which) {
  const p = PRODUCTS[which];
  setStage("intro-" + which);
  setProgress(0); octx.clearRect(0, 0, overlay.width, overlay.height);
  $("labelNo").textContent = p.no; $("labelName").textContent = p.name; $("labelLine").textContent = p.line; $("labelPrice").textContent = p.price;
  $("labelList").innerHTML = p.list.map(t => "<li>" + t + "</li>").join("");
  labelEl.hidden = true; void labelEl.offsetWidth; labelEl.hidden = false; SOUND.paper();
  snap(which === "palm" ? "02-palm-menu" : "06-face-menu", 1000);      // replay the paper-feed animation
  ticketEl.hidden = true;
  yesBtn.textContent = p.yes; yesBtn.hidden = false;
  // one reading at least: whoever kept their hand must show their face
  const must = which === "face" && !did.palm;
  skipBtn.textContent = must ? "One reading minimum" : p.skip; skipBtn.disabled = must; skipBtn.hidden = false;
}

function choose(take) {
  if (stage === "intro-palm") take ? startHand() : intro("face");
  else if (stage === "intro-face") take ? startFace() : finish();
}

// =====================================================
// 3. The palm reading
// =====================================================
const BONES = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
const px = p => ({ x: p.x * overlay.width, y: p.y * overlay.height });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Small dares after the palm is read. Two are drawn at random for each visitor.
//   x.e = [index, middle, ring, little] is each finger stretched out?   x.folded = how many of the four are curled into the palm
const GESTURES = [
  { key: "fist", label: "Made a fist", say: "Now close it. Hide it from me.", note: "Make a fist.",
    yes: "Too late. I already saw everything.", no: "You left it open. Nothing to hide, or nothing to lose.", test: x => x.folded === 4 },
  { key: "swear", label: "Swore on two fingers", say: "Two fingers up. Swear you will believe me.", note: "Index and middle finger.",
    yes: "Sworn. I will hold you to it.", no: "No oath. Noted, and printed.", test: x => x.e[0] && x.e[1] && !x.e[2] && !x.e[3] },
  { key: "point", label: "Pointed at the guilty", say: "Point at whoever is to blame.", note: "One finger will do.",
    yes: "Interesting. You pointed at me.", no: "Nobody to blame. How generous of you.", test: x => x.e[0] && !x.e[1] && !x.e[2] && !x.e[3] },
  { key: "wave", label: "Waved goodbye", say: "Wave goodbye to your secrets.", note: "Go on. Wave.",
    yes: "There they go.", no: "You are keeping them. For now.", test: (x, h) => h.swings >= 2, ms: 0 }
];

function startHand() {
  setStage("palm");
  labelEl.hidden = true; yesBtn.hidden = true; skipBtn.hidden = true;
  const pool = GESTURES.slice().sort(() => Math.random() - 0.5).slice(0, CONFIG.gestures);
  H = { t0: now(), seenAt: null, hold: 0, last: null, lastT: null, resets: 0, phase: "open", todo: pool, gi: 0, ok: 0 };
  M.startedAt = now(); M.gestures = [];
  stepEl.textContent = "Item 01 · Palm reading";
  say("Show me your palm.", "Open hand, facing me.");
}

function onHand(lm, handed) {
  if (stage !== "palm") return;
  octx.clearRect(0, 0, overlay.width, overlay.height);
  const t = now(), dt = H.lastT ? t - H.lastT : 0;
  if (H.phase === "pause") { if (lm) drawHand(lm.map(px)); if (t > H.until) H.then(); H.lastT = t; return; }
  if (!lm) {
    H.hold = 0; H.ok = 0; H.last = null; H.lastT = t; setProgress(0);
    if (H.phase === "open") say("Show me your palm.", "Open hand, facing me.");
    else { noteEl.textContent = "Come back. I was not finished."; if (t - H.since > H.todo[H.gi].max0) gestureDone(false); }
    return;
  }
  idleAt = t;
  const P = lm.map(px);
  if (H.seenAt === null) H.seenAt = t;
  drawHand(P);
  const size = dist(P[0], P[12]);                                   // wrist to middle fingertip
  const e = [8, 12, 16, 20].map(i => dist(P[i], P[0]) > dist(P[i - 2], P[0]) * 1.12);
  const folded = [8, 12, 16, 20].filter(i => dist(P[i], P[0]) < dist(P[i - 3], P[0]) * 1.3).length;

  if (H.phase === "gesture") {
    const g = H.todo[H.gi];
    if (t < H.since) { H.lastT = t; return; }          // still reading the request
    // waving: count how often the hand changes direction, left and right
    const x = P[9].x;
    if (H.wx === null) H.wx = x;
    if (Math.abs(x - H.wx) > overlay.width * 0.045) { const d = Math.sign(x - H.wx); if (H.dir && d !== H.dir) H.swings++; H.dir = d; H.wx = x; }
    const met = g.test({ e, folded }, H);
    H.ok = met ? H.ok + dt : 0; H.lastT = t;
    const need = g.ms === undefined ? 450 : g.ms;
    setProgress(need ? H.ok / need : H.swings / 2);
    if (met && H.ok >= need) gestureDone(true);
    else if (t - H.since > g.max0) gestureDone(false);
    return;
  }

  // ----- the open palm, held still -----
  const tall = (Math.max(...P.map(p => p.y)) - Math.min(...P.map(p => p.y))) / overlay.height;
  if (e.filter(Boolean).length < 4) { H.hold = 0; H.last = null; H.lastT = t; setProgress(0); say("Open it.", "All five fingers."); return; }
  if (tall < CONFIG.minHand) { H.hold = 0; H.last = null; H.lastT = t; setProgress(0); say("Closer.", "Fill the mirror with your hand."); return; }
  if (H.last) {
    const moved = P.reduce((s, p, i) => s + dist(p, H.last[i]), 0) / 21 / size;
    if (moved < CONFIG.stillness) H.hold += dt;
    else { if (H.hold > 500) H.resets++; H.hold = 0; }
  }
  H.last = P; H.lastT = t;
  setProgress(H.hold / CONFIG.holdMs);
  if (H.hold > 1500 && !H.snapped) { H.snapped = true; snap("03-palm-reading"); }
  say("Hold still.", H.resets ? "You moved. I start again." : "I am reading. Do not move.");

  if (H.hold >= CONFIG.holdMs) {
    const len = f => dist(P[f], P[f + 1]) + dist(P[f + 1], P[f + 2]) + dist(P[f + 2], P[f + 3]);
    const palm = dist(P[0], P[9]);
    const ang = (a, b) => Math.atan2(P[b].y - P[a].y, P[b].x - P[a].x);
    let spread = Math.abs(ang(5, 8) - ang(17, 20)) * 180 / Math.PI; if (spread > 180) spread = 360 - spread;
    // the tracker names hands as if the picture were a mirror; ours is not, so swap
    const label = handed && handed.label ? (handed.label === "Left" ? "right" : "left") : "unknown";
    Object.assign(M, {
      hand: label,
      showS: +((H.seenAt - H.t0) / 1000).toFixed(1),
      holdS: +(CONFIG.holdMs / 1000).toFixed(1),
      moved: H.resets,
      heldStill: H.resets <= 1,
      indexRing: +(len(5) / len(13)).toFixed(2),
      middlePalm: +(len(9) / palm).toFixed(2),
      spreadDeg: Math.round(spread)
    });
    palmPic = capturePalm(P, size);
    renderReadout(false);
    SOUND.yes();
    nextGesture("I have your lines.");
  }
}

// First the Oracle's remark, alone, long enough to read. Then the next dare, and a moment to take it in before it counts.
function nextGesture(remark) {
  setProgress(0);
  say(remark, " ");
  H.phase = "pause"; H.until = now() + readTime(remark);
  H.then = () => {
    if (H.gi >= H.todo.length) return endHand();
    const g = H.todo[H.gi];
    g.max0 = 8000;
    Object.assign(H, { phase: "gesture", since: now() + CONFIG.graceMs, ok: 0, wx: null, dir: 0, swings: 0 });
    say(g.say, g.note);
    snap("04-palm-dare-" + (H.gi + 1), CONFIG.graceMs + 700);
  };
}

function gestureDone(ok) {
  const g = H.todo[H.gi];
  M.gestures.push({ key: g.key, label: g.label, obeyed: ok, s: ok ? +((now() - H.since) / 1000).toFixed(1) : null });
  H.gi++;
  renderReadout(false);
  ok ? SOUND.yes() : SOUND.no();
  snap("05-palm-remark-" + H.gi, 500);
  nextGesture(ok ? g.yes : g.no);
}

function endHand() {
  did.palm = true;
  M.palmOrders = 1 + M.gestures.length;
  M.palmObeyed = (M.heldStill ? 1 : 0) + M.gestures.filter(g => g.obeyed).length;
  // Start writing about the hand now, while the visitor is busy with the face: the wait at the end is much shorter
  M.early = post(Object.assign(clean(M), { _only: ["hand"] }));
  intro("face");
}

function drawHand(P) {
  octx.lineWidth = 3; octx.strokeStyle = "rgba(255,226,150,0.92)"; octx.lineCap = "round";
  octx.beginPath();
  for (const [a, b] of BONES) { octx.moveTo(P[a].x, P[a].y); octx.lineTo(P[b].x, P[b].y); }
  octx.stroke();
  octx.fillStyle = "#efe4cc";
  for (const p of P) { octx.beginPath(); octx.arc(p.x, p.y, 4, 0, 6.3); octx.fill(); }
}

// =====================================================
// 4. The face reading
// =====================================================
// The Oracle says hello first, asks to be looked at, then makes three small requests. The last one is drawn at random.
const ORDERS = {
  look:  { say: "Look at me. Hold my gaze.", note: "Straight into the mirror.", ms: 1500, max: 12000, counts: false, yes: "There you are.", no: "Shifty. Very well." },
  smile: { label: "Smiled when asked", say: "Now smile. Like you mean it.", ms: 400, max: 7000, counts: true, yes: "Lovely. Almost convincing.", no: "No smile. I will remember that." },
  stop:  { label: "Stopped when asked", say: "That is enough.", ms: 400, max: 6000, counts: true, yes: "You dropped it fast. Practice?", no: "Still smiling. Suspicious." },
  tilt:  { label: "Tilted head, doubting", say: "Tilt your head. Like you doubt me.", ms: 400, max: 7000, counts: true, yes: "Good. Keep doubting. It will not help.", no: "Not even a little doubt? Brave." },
  ahh:   { label: "Opened wide", say: "Open wide. Say ahh.", ms: 400, max: 7000, counts: true, yes: "Hm. Nothing hidden in there.", no: "Lips sealed. Noted." }
};
function greeting() {
  const h = new Date().getHours();
  const hello = h < 5 ? "Up late, are we?" : h < 12 ? "Good morning." : h < 18 ? "Good afternoon." : "Good evening.";
  return pick(["Oh. Hello, you.", hello + " I was hoping it would be you.", "Ah, there you are.", hello + " What a face to bring me."]);
}

function startFace() {
  setStage("face");
  labelEl.hidden = true; yesBtn.hidden = true; skipBtn.hidden = true;
  if (!M.startedAt) M.startedAt = now();
  setProgress(0);
  const extra = pick(["tilt", "ahh"]);
  F = {
    t0: now(), keys: ["look", "smile", "stop", extra], i: 0, since: now(), ok: 0, base: null, samples: [],
    greeted: false, until: 0, blinks: 0, eyeWasShut: false, away: 0, wasAway: false, obeyed: 0, log: {}
  };
  M.extra = extra;
  stepEl.textContent = "Item 02 · Face reading";
  say("Come into the mirror.", "Let me see who walked in.");
}

function faceNumbers(lm) {
  const P = i => px(lm[i]);
  const w = dist(P(234), P(454));
  const ear = (dist(P(159), P(145)) / dist(P(33), P(133)) + dist(P(386), P(374)) / dist(P(362), P(263))) / 2;
  const mid = { x: (P(234).x + P(454).x) / 2, y: (P(234).y + P(454).y) / 2 };
  const ys = lm.map(p => p.y);
  return {
    mouth: dist(P(61), P(291)) / w,
    gape: dist(P(13), P(14)) / w,
    roll: Math.atan2(P(263).y - P(33).y, P(263).x - P(33).x) * 180 / Math.PI,
    ear,
    yaw: (P(1).x - mid.x) / w,
    tall: Math.max(...ys) - Math.min(...ys)
  };
}

function onFace(lm) {
  if (stage !== "face") return;
  octx.clearRect(0, 0, overlay.width, overlay.height);
  const t = now();
  if (lm) { idleAt = t; drawFace(lm); }

  // first, a hello — the moment a face comes into the mirror
  if (!F.greeted) {
    if (lm && faceNumbers(lm).tall > CONFIG.minFace * 0.7) { const hello = greeting(); F.greeted = true; SOUND.hello(); snap("07-face-hello", 600); F.until = t + readTime(hello) + 600; say(hello, "Do not be shy. I only look."); }
    return;
  }
  if (F.until) {
    if (t < F.until) return;
    const then = F.then; F.until = 0; F.then = null; F.lastT = t;
    if (then) return then();
    F.since = t + CONFIG.graceMs; say(ORDERS.look.say, ORDERS.look.note); snap("08-face-1-look", 1200);
  }

  const key = F.keys[F.i], o = ORDERS[key];
  if (t < F.since) { F.lastT = t; return; }            // still reading the request
  if (!lm) {
    if (!F.wasAway && F.base) { F.away++; F.wasAway = true; }
    F.ok = 0; noteEl.textContent = "Where did you go?";
    if (t - F.since > o.max) nextOrder(false);
    return;
  }
  const n = faceNumbers(lm);
  if (n.tall < CONFIG.minFace) { F.ok = 0; noteEl.textContent = "Closer."; F.lastT = t; return; }

  const dt = F.lastT ? t - F.lastT : 0; F.lastT = t;
  const away = Math.abs(n.yaw) > CONFIG.lookAway;
  let met = false;

  if (key === "look") {
    met = !away;
    if (met) F.samples.push(n);
  } else {
    // things it notices without telling you
    const shut = n.ear < F.base.ear * CONFIG.eyesShut;
    if (shut && !F.eyeWasShut) F.blinks++;
    F.eyeWasShut = shut;
    if (away && !F.wasAway) F.away++;
    F.wasAway = away;

    if (key === "smile") met = n.mouth > F.base.mouth * CONFIG.smileUp;
    if (key === "stop")  met = n.mouth < F.base.mouth * (1 + (CONFIG.smileUp - 1) * 0.45);
    if (key === "tilt")  met = Math.abs(n.roll - F.base.roll) > CONFIG.tiltDeg;
    if (key === "ahh")   met = n.gape > Math.max(CONFIG.gape, F.base.gape * 2.5);
  }

  F.ok = met ? F.ok + dt : 0;
  setProgress(F.ok / o.ms);

  if (F.ok >= o.ms) {
    if (key === "look") {
      const avg = k => F.samples.reduce((s, x) => s + x[k], 0) / F.samples.length;
      F.base = { mouth: avg("mouth"), ear: avg("ear"), roll: avg("roll"), gape: avg("gape") };
      facePic = captureFace(lm);
    }
    F.log[key] = +((t - F.since - o.ms) / 1000).toFixed(1);
    nextOrder(true);
  } else if (t - F.since > o.max) {
    if (key === "look") {             // never looked straight: take what we have and move on
      F.base = { mouth: n.mouth, ear: Math.max(n.ear, 0.2), roll: n.roll, gape: n.gape };
      facePic = captureFace(lm);
    }
    nextOrder(false);
  }
}

function nextOrder(done) {
  const key = F.keys[F.i], o = ORDERS[key];
  if (o.counts) { if (done) F.obeyed++; M[key + "Obeyed"] = done; M[key + "S"] = done ? Math.max(0, F.log[key]) : null; }
  F.i++; F.since = now(); F.ok = 0; setProgress(0);
  renderReadout(false);
  // first the Oracle's remark, alone, long enough to read; then the next request, and a moment before it counts
  const remark = done ? o.yes : o.no;
  say(remark, " ");
  done ? SOUND.yes() : SOUND.no();
  snap("09-face-remark-" + F.i, 500);
  F.until = now() + readTime(remark);
  F.then = () => {
    if (F.i >= F.keys.length) return endFace();
    const next = ORDERS[F.keys[F.i]];
    F.since = now() + CONFIG.graceMs; F.ok = 0;
    say(next.say, next.note || " ");
    snap("08-face-" + (F.i + 1) + "-" + F.keys[F.i], CONFIG.graceMs + 500);
  };
}

function endFace() {
  did.face = true;
  M.faceOrders = 3; M.faceObeyed = F.obeyed;
  M.blinks = F.blinks; M.away = F.away;
  finish();
}

function drawFace(lm) {
  octx.fillStyle = "rgba(240,228,196,0.85)";
  for (let i = 0; i < lm.length; i += 2) { const p = px(lm[i]); octx.fillRect(p.x - 1.5, p.y - 1.5, 3, 3); }
  octx.strokeStyle = "#efe4cc"; octx.lineWidth = 2.5;
  for (const [a, b] of [[33, 133], [362, 263], [61, 291]]) {
    const A = px(lm[a]), B = px(lm[b]); octx.beginPath(); octx.moveTo(A.x, A.y); octx.lineTo(B.x, B.y); octx.stroke();
  }
}

// =====================================================
// 5. The writing: a small ceremony while the local model works
// =====================================================
const clean = m => { const c = Object.assign({}, m); delete c.early; delete c.startedAt; return c; };
const post = body => fetch("/api/reading", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  .then(r => r.json()).catch(() => ({}));

function finish() {
  setStage("done");
  setProgress(0); octx.clearRect(0, 0, overlay.width, overlay.height);
  labelEl.hidden = true; yesBtn.hidden = true; skipBtn.hidden = true;
  M.orders = (M.palmOrders || 0) + (M.faceOrders || 0);
  M.obeyed = (M.palmObeyed || 0) + (M.faceObeyed || 0);
  M.blinks = M.blinks || 0; M.away = M.away || 0;
  M.totalS = +((now() - M.startedAt) / 1000).toFixed(1);
  M.took = [did.palm && "palm", did.face && "face"].filter(Boolean);
  ready = armed = false;

  orbEl.hidden = false; orbEl.className = "orb";
  $("palmFig").hidden = !did.palm; $("faceFig").hidden = !did.face;
  stepEl.textContent = "The writing";
  say("Give me a moment.", "I am writing you down. Watch the paper.");
  readoutEl.innerHTML = "";
  SOUND.hum(true);
  snap("10-writing", 6000); snap("11-writing-notes", 15000);
  printBtn.hidden = false; againBtn.hidden = false;

  // the server numbers the visitor and asks the local model for the words
  // (the hand's words were asked for earlier, in endHand; here the face and the verdict are added)
  const mine = M, my = round;
  reading = (mine.early || Promise.resolve({}))
    .then(h => post(Object.assign(clean(mine), { _only: [did.palm && !h.hand && "hand", did.face && "face", "verdict"].filter(Boolean), _have: h })))
    .then(r => {
      readingNo = r.no || Math.floor(Math.random() * 9000) + 1;
      const fb = fallbackReading(mine);
      // every word comes from the local model; the built-in text is used only if the model cannot be reached at all
      const R = { hand: did.palm ? r.hand || fb.hand : null, face: did.face ? r.face || fb.face : null, verdict: r.verdict || fb.verdict, source: r.source || "built-in" };
      if (my === round && stage === "done") written();
      return R;
    });
  ceremony(my);
}

// While the model writes: the ball glows, the Oracle mutters, and the ticket types itself, letter by letter, without stopping:
// first what was measured, then a first glimpse of the reading, then whatever the Oracle is thinking, until the words are ready.
// The visitor can swipe the paper to read back; it follows the typing again once they return to the bottom.
let stick = true;
scrollEl.addEventListener("scroll", () => { stick = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 30; });
const follow = () => { if (stick) scrollEl.scrollTop = scrollEl.scrollHeight; };

async function ceremony(my) {
  const alive = () => my === round && stage === "done";
  const chants = [
    "Warming the glass…", did.palm && "Unfolding your lines…", did.face && "Weighing your smile…", "Asking the ones who came before you…",
    did.palm && "Counting what your fingers would not say…", did.face && "Measuring the distance between your eyes and the truth…",
    "Choosing a day for it to happen…", "Sealing it in ink…"
  ].filter(Boolean);
  (async () => { for (let i = 0; alive() && !ready; i++) { chant(chants[i % chants.length]); await wait(3200); } })();

  const type = async (el, text, ms) => {
    el.classList.add("caret");
    for (let i = 1; i <= text.length && alive(); i++) { el.textContent = text.slice(0, i); follow(); if (i % 2 && text[i - 1] !== " ") SOUND.key(); await wait(ms || CONFIG.typeMs); }
    el.classList.remove("caret");
  };
  const line = async (cls, text, ms) => { const p = document.createElement("p"); p.className = cls; readoutEl.appendChild(p); await type(p, text, ms); if (cls === "muse" && alive()) SOUND.line(); };
  const row = async (label, value) => {
    readoutEl.insertAdjacentHTML("beforeend", '<div class="row"><span></span><i></i><b></b></div>');
    const r = readoutEl.lastElementChild;
    await type(r.children[0], label); await type(r.children[2], String(value));
  };
  let glimpsed = false, earlyText = null;
  mine_early().then(t => { earlyText = t; });
  const glimpse = async text => {
    glimpsed = true;
    await line("t", "A FIRST GLIMPSE", 30);
    await line("glimpse", text.split(/(?<=[.!?])\s/)[0], 30);
  };

  readoutEl.innerHTML = ""; ticketEl.hidden = false; swipeEl.hidden = false; stick = true;
  for (const r of rowData(true)) { if (!alive()) return; r.t ? await line("t", r.t, 26) : await row(r.label, r.value); }
  const musings = thoughts();
  for (let i = 0; alive() && !ready; i++) {
    if (!glimpsed && earlyText) { await glimpse(earlyText); continue; }
    if (i === 0) await line("t", "NOTES", 30);
    await line("muse", musings[i % musings.length], 24);
    await wait(420);
  }
  if (!alive()) return;
  const R = await reading;
  if (!glimpsed) await glimpse(R.hand || R.face || R.verdict);
  if (!alive()) return;
  await line("t", "IT IS WRITTEN", 30);
  readoutEl.insertAdjacentHTML("beforeend", '<div class="row"><span>THE REST</span><i></i><b class="ink">is on your receipt</b></div>');
  follow();
}

// What the Oracle mutters on the ticket while it writes: remarks about this visitor first, then its own business.
function thoughts() {
  const out = [];
  if (did.palm) {
    out.push("You offered your " + M.hand + " hand after " + M.showS + " seconds. I counted.");
    out.push(M.moved ? "You moved when I said hold still. It is in the file." : "You held still when told. Not everyone does.");
    for (const g of M.gestures || []) out.push(g.label + ": " + (g.obeyed ? "you did it. I wrote that down." : "you would not. I wrote that down too."));
  } else out.push("You kept your hand to yourself. That tells me something as well.");
  if (did.face) {
    out.push(M.smileObeyed ? "You smiled when I asked. People usually do." : "You would not smile for me. Underlined.");
    out.push("Blinks: " + M.blinks + ". Glances away: " + M.away + ". Small things. I keep them.");
  } else out.push("You stayed hidden. I looked anyway.");
  return out.concat([
    "Comparing you with the ones who came before…", "Crossing out what you hoped I would not see…", "Choosing a day for it to happen…",
    "Checking the spelling of your future…", "Sharpening the last sentence…", "Deciding how much of it to tell you…",
    "Removing one comfort. Adding one warning…", "Almost. Do not go anywhere…"
  ]);
}
const mine_early = () => (M.early || Promise.resolve({})).then(h => h.hand || null);
function chant(t) { chantEl.textContent = t; chantEl.classList.remove("swap"); void chantEl.offsetWidth; chantEl.classList.add("swap"); }

// The words are written.
function written() {
  ready = true;
  SOUND.hum(false); SOUND.written(); snap("12-written", 3000);
  orbEl.classList.remove("fast"); orbEl.classList.add("still");
  chant("It is written.");
  say("It is written.", "Reading No. " + String(readingNo).padStart(4, "0") + ". Take it with you.");
  printBtn.classList.add("ready");
  // keep a picture of this page (saved on the Pi, in the folder "saved")
  const no = readingNo, my = round;
  setTimeout(() => { if (my === round && stage === "done") keep("/api/shot", { no }); }, 700);
  if (armed) printSlip();
}

// Only if the local model cannot be reached at all (Ollama not running): the Oracle still has something to say.
function fallbackReading(m) {
  const any = (arr, n) => arr[Math.abs(Math.round((n || 0) * 100)) % arr.length];
  const hand = (m.indexRing >= 1 ? "Your index finger outruns your ring finger: you point before you promise. " : "Your ring finger is the longer one: you commit first and explain later. ") + any([
    "Line A breaks where B begins, so before the month is out you will choose between someone and something.",
    "Line C bends early, which means a move, or a door, arrives sooner than you planned for.",
    "A and B run side by side without touching: an offer is coming that your head will like and your heart will not."
  ], m.spreadDeg);
  const widest = m.courts ? m.courts.indexOf(Math.max(...m.courts)) : 1;
  const face = ["Court I leads: you think first, and it shows before you speak. ", "Court II leads: you carry things through once you begin, even the wrong ones. ", "Court III leads: you outlast the people who doubt you. "][widest] +
    (m.smileObeyed ? "You smiled when asked, so soon you will say yes to a request you meant to refuse."
                   : "You would not smile for me, so soon you will refuse something everyone expects you to accept.");
  const verdict = any([
    "Something you have been putting off will choose its own day. It will be sooner than you would have picked.",
    "Within nine days someone will ask you for an answer you have already given yourself.",
    "The thing you are waiting for arrives the week you stop checking for it."
  ], m.totalS) + (m.obeyed === m.orders ? " You will do as you are told about it." : " You will not do it the way you were told.");
  return { hand, face, verdict };
}

// =====================================================
// 6. The ticket: what has been read so far
// =====================================================
function rowData(final) {
  const out = [];
  const add = (label, value) => out.push({ label, value });
  const yn = (ok, s) => ok ? "YES" + (s !== null && s !== undefined ? ", " + s + " s" : "") : "NO";
  if (M.hand) {
    out.push({ t: "01 PALM" });
    add("Hand offered", M.hand.toUpperCase() + ", after " + M.showS + " s");
    add("Held still when told", M.moved ? "MOVED " + M.moved + "×" : "YES");
    add("Index ÷ ring finger", M.indexRing);
    add("Fingers, spread", M.spreadDeg + "°");
    for (const g of M.gestures || []) add(g.label, yn(g.obeyed, g.s));
  } else if (final) { out.push({ t: "01 PALM" }); add("Hand", "KEPT TO YOURSELF"); }
  const faceRows = ["smile", "stop", M.extra].filter(k => k && (k + "Obeyed") in M);
  if (faceRows.length || (final && did.face)) {
    out.push({ t: "02 FACE" });
    for (const k of faceRows) add(ORDERS[k].label, yn(M[k + "Obeyed"], M[k + "S"]));
    if (final) { add("Blinks", M.blinks); add("Looked away", M.away + "×"); }
  } else if (final) { out.push({ t: "02 FACE" }); add("Face", "STAYED HIDDEN"); }
  if (final) {
    out.push({ t: "TOTAL" });
    add("Obedience", M.orders ? Math.round(M.obeyed / M.orders * 100) + "%" : "—");
    add("Attention paid", Math.round(M.totalS) + " s");
  }
  return out;
}
const rows = final => rowData(final).map(r => r.t ? '<p class="t">' + r.t + "</p>" : '<div class="row"><span>' + r.label + "</span><i></i><b>" + r.value + "</b></div>");
function renderReadout(final) { const r = rows(final); readoutEl.innerHTML = r.join(""); ticketEl.hidden = !r.length; scrollEl.scrollTop = scrollEl.scrollHeight; }

// =====================================================
// 7. Pictures for the printer (1-bit, like the thermal head)
// =====================================================
// Crops a square from the camera, mirrored so it matches what the visitor saw.
function grab(cx, cy, half, S) {
  const c = document.createElement("canvas"); c.width = c.height = S;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.fillStyle = "#fff"; g.fillRect(0, 0, S, S);
  g.translate(S, 0); g.scale(-1, 1);
  g.drawImage(video, cx - half, cy - half, half * 2, half * 2, 0, 0, S, S);
  return c;
}

function gray(canvas) {
  const S = canvas.width, d = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, S, S).data;
  const g = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  return g;
}

function blurred(canvas, r) {
  const c = document.createElement("canvas"); c.width = c.height = canvas.width;
  const g = c.getContext("2d", { willReadFrequently: true }); g.filter = "blur(" + r + "px)"; g.drawImage(canvas, 0, 0);
  return gray(c);
}

// Floyd–Steinberg: greys become a pattern of dots. Returns 1 = black.
function dither(g, S) {
  const bits = new Uint8Array(S * S), e = Float32Array.from(g);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = y * S + x, v = e[i], q = v < 128 ? 0 : 255, err = v - q;
    bits[i] = q === 0 ? 1 : 0;
    if (x + 1 < S) e[i + 1] += err * 7 / 16;
    if (y + 1 < S) { if (x > 0) e[i + S - 1] += err * 3 / 16; e[i + S] += err * 5 / 16; if (x + 1 < S) e[i + S + 1] += err / 16; }
  }
  return bits;
}

function paint(bits, S) {
  const c = document.createElement("canvas"); c.width = c.height = S;
  const g = c.getContext("2d", { willReadFrequently: true }), im = g.createImageData(S, S);
  for (let i = 0; i < S * S; i++) { const v = bits[i] ? 0 : 255; im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = v; im.data[i * 4 + 3] = 255; }
  g.putImageData(im, 0, 0);
  return c;
}
function show(canvas, pic) {
  const o = canvas.getContext("2d"); o.imageSmoothingEnabled = false; o.clearRect(0, 0, canvas.width, canvas.height);
  o.drawImage(pic, 0, 0, canvas.width, canvas.height);
}

// drawing helpers for the analysis marks: black line with a white edge, so it reads on any texture
function mark(g, draw, w, dash) {
  g.save(); g.lineCap = g.lineJoin = "round"; g.setLineDash(dash || []);
  g.strokeStyle = "#fff"; g.lineWidth = w + 5; g.beginPath(); draw(g); g.stroke();
  g.strokeStyle = "#000"; g.lineWidth = w; g.beginPath(); draw(g); g.stroke(); g.restore();
}
function tag(g, t, x, y, r) {
  g.save(); g.fillStyle = "#fff"; g.strokeStyle = "#000"; g.lineWidth = 2; g.beginPath(); g.arc(x, y, r, 0, 6.3); g.fill(); g.stroke();
  g.fillStyle = "#000"; g.font = "bold " + Math.round(r * 1.25) + 'px "DejaVu Sans Mono", Menlo, monospace'; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(t, x, y + 1); g.restore();
}
const mix = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

// The hand: cut out along its own shape, the creases pulled forward, then the
// Oracle's analysis drawn over it. The three lines (A heart, B head, C life) are
// placed from the geometry of this hand, where a palm reader would look for them.
function capturePalm(P, size) {
  const S = CONFIG.picPx;
  const xs = P.map(p => p.x), ys = P.map(p => p.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const half = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2 * 1.22;
  const src = grab(cx, cy, half, S);
  const g0 = gray(src), b = blurred(src, S / 26);

  const m = document.createElement("canvas"); m.width = m.height = S;
  const mg = m.getContext("2d", { willReadFrequently: true });
  const T = p => ({ x: S - (p.x - (cx - half)) / (half * 2) * S, y: (p.y - (cy - half)) / (half * 2) * S });
  const Q = P.map(T), k = S / (half * 2);
  mg.strokeStyle = mg.fillStyle = "#fff"; mg.lineCap = mg.lineJoin = "round"; mg.lineWidth = size * 0.17 * k;
  mg.beginPath(); for (const [a, c2] of BONES) { mg.moveTo(Q[a].x, Q[a].y); mg.lineTo(Q[c2].x, Q[c2].y); } mg.stroke();
  mg.beginPath(); [0, 1, 2, 5, 9, 13, 17].forEach((i, n) => n ? mg.lineTo(Q[i].x, Q[i].y) : mg.moveTo(Q[i].x, Q[i].y)); mg.closePath(); mg.fill(); mg.stroke();
  const mask = mg.getImageData(0, 0, S, S).data;

  let sum = 0, cnt = 0;
  for (let i = 0; i < S * S; i++) if (mask[i * 4] > 128) { sum += g0[i]; cnt++; }
  const mean = cnt ? sum / cnt : 128;
  const out = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++)
    out[i] = mask[i * 4] > 128 ? Math.max(0, Math.min(255, 196 + (g0[i] - b[i]) * 5 + (g0[i] - mean) * 0.18)) : 255;
  const pic = paint(dither(out, S), S), g = pic.getContext("2d");

  // --- analysis ---
  const curve = (a, c, e) => gg => { gg.moveTo(a.x, a.y); gg.quadraticCurveTo(c.x, c.y, e.x, e.y); };
  const A0 = mix(Q[17], Q[0], 0.20), A1 = mix(mix(Q[5], Q[9], 0.5), Q[0], 0.12), Ac = mix(Q[13], Q[0], 0.32);
  const B0 = mix(Q[5], Q[1], 0.45), B1 = mix(Q[17], Q[0], 0.52), Bc = mix(Q[9], Q[0], 0.44);
  const C1 = mix(Q[0], Q[1], 0.22), Cc = mix(mix(Q[9], Q[0], 0.58), Q[2], 0.2);
  mark(g, curve(A0, Ac, A1), 2.4);
  mark(g, curve(B0, Bc, B1), 2.4, [7, 5]);
  mark(g, curve(B0, Cc, C1), 2.4, [2, 5]);
  // index and ring finger, measured
  for (const f of [5, 13]) mark(g, gg => { gg.moveTo(Q[f].x, Q[f].y); gg.lineTo(Q[f + 1].x, Q[f + 1].y); gg.lineTo(Q[f + 2].x, Q[f + 2].y); gg.lineTo(Q[f + 3].x, Q[f + 3].y); }, 1.3);
  for (const t of [4, 8, 12, 16, 20]) mark(g, gg => gg.arc(Q[t].x, Q[t].y, 5, 0, 6.3), 1.3);
  const r = Math.max(10, S * 0.042);
  tag(g, "A", A0.x, A0.y, r); tag(g, "B", B1.x, B1.y, r); tag(g, "C", C1.x, C1.y, r);
  // corner brackets, like a scan
  g.strokeStyle = "#000"; g.lineWidth = 2; const q = 16, e = 5;
  g.beginPath(); for (const [x, y, dx, dy] of [[e, e, 1, 1], [S - e, e, -1, 1], [e, S - e, 1, -1], [S - e, S - e, -1, -1]]) { g.moveTo(x + dx * q, y); g.lineTo(x, y); g.lineTo(x, y + dy * q); } g.stroke();

  show(palmOut, pic);
  return pic;
}

// The face: grey, stretched, dotted. Over it, the three "courts" of face reading
// (I brow, II nose, III chin) measured on this face, and a black bar where the eyes are.
const OVAL = [10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109];
function captureFace(lm) {
  const S = CONFIG.picPx, P = lm.map(px);
  const xs = P.map(p => p.x), ys = P.map(p => p.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2 - (Math.max(...ys) - Math.min(...ys)) * 0.06;
  const half = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2 * 1.3;
  const src = grab(cx, cy, half, S);
  const g0 = gray(src);
  const sorted = Float32Array.from(g0).sort(), lo = sorted[Math.floor(S * S * 0.03)], hi = sorted[Math.floor(S * S * 0.97)];
  for (let i = 0; i < S * S; i++) g0[i] = Math.max(0, Math.min(255, 40 + (g0[i] - lo) / Math.max(1, hi - lo) * 215));
  const pic = paint(dither(g0, S), S), g = pic.getContext("2d");
  const T = p => ({ x: S - (p.x - (cx - half)) / (half * 2) * S, y: (p.y - (cy - half)) / (half * 2) * S });
  const Q = i => T(P[i]);

  // the three courts: forehead to brow, brow to nose, nose to chin
  const top = Q(10), brow = Q(9), nose = Q(2), chin = Q(152), whole = dist(top, chin) || 1;
  const c1 = Math.round(dist(top, brow) / whole * 100), c2 = Math.round(dist(brow, nose) / whole * 100);
  M.courts = [c1, c2, 100 - c1 - c2];
  M.mouthFace = +(dist(P[61], P[291]) / dist(P[234], P[454])).toFixed(2);

  mark(g, gg => OVAL.forEach((i, n) => { const p = Q(i); n ? gg.lineTo(p.x, p.y) : gg.moveTo(p.x, p.y); }) || gg.closePath(), 2);
  mark(g, gg => { gg.moveTo(top.x, top.y); gg.lineTo(chin.x, chin.y); }, 1.5, [3, 6]);
  const L = Math.min(Q(234).x, Q(454).x) - 10, Rr = Math.max(Q(234).x, Q(454).x) + 10;
  for (const p of [top, brow, nose, chin]) mark(g, gg => { gg.moveTo(L, p.y); gg.lineTo(Rr, p.y); }, 1.5, [7, 5]);
  const rr = Math.max(10, S * 0.036), tx = Math.min(S - rr - 3, Rr + rr + 2);
  tag(g, "I", tx, (top.y + brow.y) / 2, rr); tag(g, "II", tx, (brow.y + nose.y) / 2, rr); tag(g, "III", tx, (nose.y + chin.y) / 2, rr);
  const m1 = Q(61), m2 = Q(291);
  mark(g, gg => { gg.moveTo(m1.x, m1.y); gg.lineTo(m2.x, m2.y); gg.moveTo(m1.x, m1.y - 6); gg.lineTo(m1.x, m1.y + 6); gg.moveTo(m2.x, m2.y - 6); gg.lineTo(m2.x, m2.y + 6); }, 2);

  if (!CONFIG.showEyes) {
    const eyeY = (Q(33).y + Q(263).y) / 2, bar = Math.round(S * 0.085);
    g.fillStyle = "#000"; g.fillRect(Math.round(S * 0.06), Math.round(eyeY - bar), Math.round(S * 0.88), bar * 2);
    g.fillStyle = "#fff"; g.font = "bold " + Math.round(bar * 0.9) + 'px "DejaVu Sans Mono", Menlo, monospace'; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText("R E T A I N E D", S / 2, eyeY + 1);
  }
  g.strokeStyle = "#000"; g.lineWidth = 2; const q = 18, e = 5;
  g.beginPath(); for (const [x, y, dx, dy] of [[e, e, 1, 1], [S - e, e, -1, 1], [e, S - e, 1, -1], [S - e, S - e, -1, -1]]) { g.moveTo(x + dx * q, y); g.lineTo(x, y); g.lineTo(x, y + dy * q); } g.stroke();

  show(faceOut, pic);
  return pic;
}

// =====================================================
// 8. The receipt (drawn by receipt.js), and the way out
// =====================================================
async function printSlip() {
  const my = round;
  printBtn.disabled = true; printBtn.classList.remove("ready"); printBtn.textContent = "Printing…";
  orbEl.classList.remove("still"); orbEl.classList.add("fast");
  chant("Pressing it into paper…");
  say("Printing.", "Do not pull. It comes out when it is ready.");
  const R = await reading;
  const job = await RECEIPT.build(M, R, readingNo, did.palm ? palmPic : null, did.face ? facePic : null);
  ORACLE.lastJob = job; ORACLE.lastReading = R;
  // keep the receipt exactly as it is printed (saved on the Pi, in the folder "saved")
  keep("/api/save", { no: readingNo, jpg: RECEIPT.preview(job).toDataURL("image/jpeg", 0.92) });
  let printed = false, why = "";
  try {
    const res = await fetch("/api/print", { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: job.bytes });
    const r = await res.json(); printed = r.printed; why = r.reason || "";
  } catch (e) { why = e.message; }
  if (my !== round) return;
  if (printed) await wait(2500);            // let the paper start coming out before the goodbye
  if (my === round) toBye(printed, why, job);
}

// The door: thank you, what to do with the two halves of the paper, come again.
function toBye(printed, why, job) {
  setStage("bye");
  SOUND.hum(false); SOUND.bye(); snap("13-goodbye", 1200);
  orbEl.hidden = true;
  $("byeNo").textContent = "READING NO. " + String(readingNo).padStart(4, "0") + " · " + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  $("byeLine").textContent = pick([
    "Come again. Next time I will already know you.",
    "Do come back. I will have missed your " + (did.face ? "face" : "hand") + ".",
    "Go gently. Most of it has not happened yet."
  ]);
  const my = round; let left = Math.round(CONFIG.byeMs / 1000);
  const note = $("byeNote");
  if (!printed) { note.textContent = "No printer here (" + why + "). Showing the receipt instead."; showSlip(job); }
  const count = () => {
    if (my !== round || stage !== "bye") return;
    if (printed) note.textContent = "The shop opens again in " + left + " s.";
    if (left-- <= 0) return toCover();
    byeTimer = setTimeout(count, 1000);
  };
  count();
}

// A picture of every screen of one visit (see "tour.on" in serve.py). When the tour is off, the server just says no.
function snap(tag, after) { const my = round; setTimeout(() => { if (my === round) keep("/api/shot", { tag }); }, after || 0); }

// Ask the server to keep a picture; nothing on screen changes if it cannot
function keep(path, body) {
  return fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    .then(r => r.json()).then(r => { ORACLE.kept = (ORACLE.kept || []).concat([r]); }).catch(() => {});
}

// On a laptop without the printer: show the receipt on screen (tap to close)
function showSlip(job) {
  const c = RECEIPT.preview(job);
  const wrap = document.createElement("div");
  wrap.style.cssText = "position:fixed;inset:0;z-index:9;background:rgba(11,8,32,.94);overflow:auto;text-align:center;padding:20px";
  c.style.cssText = "width:min(380px,84vw);box-shadow:0 20px 60px #000";
  wrap.appendChild(c); wrap.onclick = () => wrap.remove(); document.body.appendChild(wrap);
}

// =====================================================
// 9. Buttons, keys, and a test hook
// =====================================================
// the bell on the counter: it rings, then the first product is brought out
enterBtn.addEventListener("click", () => {
  if (stage !== "cover" || enterBtn.classList.contains("ding")) return;
  const my = round;
  snap("01-cover");
  enterBtn.classList.add("ding");
  ding();
  setTimeout(() => { enterBtn.classList.remove("ding"); if (my === round && stage === "cover") intro("palm"); }, 1000);
});

// =====================================================
// Sounds. All of them are made here from pure tones and a little hiss: no files, nothing to download.
// (Heard only if the screen, or something plugged into the Pi, has a loudspeaker.)
// Your own bell: put a file art/bell.mp3 in the folder and it is played instead of the made one.
// =====================================================
const bellFile = new Audio(); bellFile.preload = "auto";
bellFile.addEventListener("canplaythrough", () => { bellFile.ok = true; });
bellFile.src = "art/bell.mp3";
const SOUND = (() => {
  let ac = null, out = null, hiss = null, hum = null;
  const on = () => {
    if (!CONFIG.sound) return null;
    try {
      if (!ac) {
        ac = new (window.AudioContext || window.webkitAudioContext)();
        out = ac.createGain(); out.gain.value = CONFIG.volume; out.connect(ac.destination);
        hiss = ac.createBuffer(1, ac.sampleRate / 2, ac.sampleRate);
        const d = hiss.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      }
      if (ac.state === "suspended") ac.resume();
      return ac;
    } catch (e) { return null; }
  };
  // one note: it starts at once and dies away
  const note = (hz, after, secs, loud, shape) => {
    const t = ac.currentTime + (after || 0), o = ac.createOscillator(), g = ac.createGain();
    o.type = shape || "sine"; o.frequency.value = hz;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(loud, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + secs);
    o.connect(g).connect(out); o.start(t); o.stop(t + secs + 0.05);
  };
  // a short breath of hiss, coloured by a filter: paper, keys
  const puff = (hz, after, secs, loud) => {
    const t = ac.currentTime + (after || 0), s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
    s.buffer = hiss; f.type = "bandpass"; f.frequency.value = hz; f.Q.value = 1.2;
    g.gain.setValueAtTime(loud, t); g.gain.exponentialRampToValueAtTime(0.0001, t + secs);
    s.connect(f).connect(g).connect(out); s.start(t, Math.random() * 0.3, secs + 0.02);
  };
  const play = fn => () => { if (on()) try { fn(); } catch (e) {} };
  return {
    // the desk bell: one bright note and its overtones
    bell: play(() => { if (bellFile.ok) { bellFile.currentTime = 0; bellFile.play(); return; }
      for (const [hz, loud, secs] of [[1568, 0.3, 1.9], [3136, 0.13, 1.2], [4704, 0.07, 0.8], [6272, 0.03, 0.5], [2093, 0.05, 1.4]]) note(hz, 0, secs, loud); }),
    paper: play(() => { puff(2600, 0, 0.32, 0.22); puff(900, 0.05, 0.25, 0.1); }),            // a label slides onto the counter
    tap: play(() => { note(660, 0, 0.09, 0.12, "triangle"); }),                                 // a button
    hello: play(() => { note(784, 0, 0.5, 0.14); note(1175, 0.16, 0.7, 0.14); }),               // a face comes into the mirror
    yes: play(() => { note(988, 0, 0.35, 0.13); note(1319, 0.09, 0.6, 0.13); }),                // the visitor did as asked
    no: play(() => { note(330, 0, 0.45, 0.14, "triangle"); note(262, 0.12, 0.6, 0.14, "triangle"); }),   // the visitor did not
    key: play(() => { puff(3400 + Math.random() * 1400, 0, 0.035, 0.1); }),                     // one key of the typewriter
    line: play(() => { note(2093, 0, 0.5, 0.05); }),                                            // the small bell at the end of a typed line
    written: play(() => { [523, 659, 784, 1047, 1319].forEach((hz, i) => note(hz, i * 0.11, 1.8, 0.1)); }),   // it is written
    bye: play(() => { note(1319, 0, 0.6, 0.13); note(1047, 0.2, 0.9, 0.13); note(784, 0.42, 1.4, 0.11); }),   // the door, on the way out
    // while the Oracle writes: a low, slow hum from the crystal ball
    hum: on2 => {
      if (!on2) { if (hum) { const h = hum; hum = null; try { h.g.gain.cancelScheduledValues(ac.currentTime); h.g.gain.linearRampToValueAtTime(0.0001, ac.currentTime + 0.8); h.stop(ac.currentTime + 0.9); } catch (e) {} } return; }
      if (hum || !on()) return;
      try {
        const g = ac.createGain(), a = ac.createOscillator(), b = ac.createOscillator(), wob = ac.createOscillator(), depth = ac.createGain();
        a.frequency.value = 110; b.frequency.value = 164.8; wob.frequency.value = 0.35; depth.gain.value = 0.02;
        g.gain.setValueAtTime(0.0001, ac.currentTime); g.gain.linearRampToValueAtTime(0.05, ac.currentTime + 1.5);
        wob.connect(depth).connect(g.gain); a.connect(g); b.connect(g); g.connect(out);
        for (const o of [a, b, wob]) o.start();
        hum = { g, stop: t => { for (const o of [a, b, wob]) o.stop(t); } };
      } catch (e) {}
    }
  };
})();
const ding = SOUND.bell;
yesBtn.addEventListener("click", () => { SOUND.tap(); choose(true); });
skipBtn.addEventListener("click", () => { SOUND.tap(); choose(false); });
againBtn.addEventListener("click", toCover);
nextBtn.addEventListener("click", toCover);
printBtn.addEventListener("click", () => {
  if (ready) return printSlip();
  // asked before the words are finished: it prints by itself the moment they are
  armed = true; printBtn.disabled = true; printBtn.textContent = "Prints when written";
  orbEl.classList.add("fast");
  say("Almost.", "Stay there. It will print the moment it is written.");
});
document.addEventListener("pointerdown", () => { idleAt = now(); });

// Back to the desktop: the first tap asks, the second tap (within 3 seconds) closes everything
const exitBtn = $("exit");
let exitTimer = 0;
exitBtn.addEventListener("click", () => {
  if (!exitBtn.classList.contains("armed")) {
    exitBtn.classList.add("armed"); exitBtn.textContent = "Tap again to exit";
    exitTimer = setTimeout(() => { exitBtn.classList.remove("armed"); exitBtn.innerHTML = "✕ &nbsp;Desktop"; }, 3000);
    return;
  }
  clearTimeout(exitTimer); exitBtn.textContent = "Closing…";
  fetch("/api/quit", { method: "POST" }).catch(() => {}).finally(() => setTimeout(() => window.close(), 1500));
});
document.addEventListener("keydown", e => {
  const k = e.key.toLowerCase();
  if (k === " ") { e.preventDefault(); stage === "cover" ? intro("palm") : stage.startsWith("intro") ? choose(true) : stage === "bye" ? toCover() : null; }
  if (k === "s" && stage.startsWith("intro") && !skipBtn.disabled) choose(false);
  if (k === "p" && stage === "done") printBtn.click();
  if (k === "escape") toCover();
  if (k === "f") document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
});

// Your own pictures instead of the drawings: put PNG files (transparent background) in the folder "art".
//   art/sun.png · art/moon.png   the sun (top left) and the moon (bottom right); without them there is no sun or moon
//   art/star.png                 the stars scattered over the night; without it they are small plain marks
//   art/ball.png                 the crystal ball of the waiting scene; without it the drawn one stays
for (const el of document.querySelectorAll("[data-art]")) {
  const src = "art/" + el.dataset.art + ".png", probe = new Image();
  probe.onload = () => {
    if (el instanceof SVGElement) {                 // inside the waiting scene: the picture takes the place of the drawing, and moves like it
      const [x, y, w, h] = el.dataset.box.split(" ").map(Number);
      const im = document.createElementNS("http://www.w3.org/2000/svg", "image");
      im.setAttribute("href", src); im.setAttribute("x", x); im.setAttribute("y", y); im.setAttribute("width", w); im.setAttribute("height", h);
      el.removeAttribute("transform");
      for (const c of Array.from(el.children)) if (!c.classList.contains("glow")) c.remove();
      el.appendChild(im);
    } else { el.innerHTML = ""; el.style.backgroundImage = "url(" + src + ")"; el.classList.add("art"); }
  };
  probe.src = src;
}

// For testing without a real hand or face: ORACLE.fake() plays the visitor's hand and face
// with made-up tracking points (the buttons still have to be pressed).
const ORACLE = window.ORACLE = {
  faking: false, get M() { return M; }, get stage() { return stage; }, get ready() { return ready; }, get did() { return did; },
  fake(refuse) {
    ORACLE.faking = true;
    const base = [[.50,.86],[.40,.78],[.33,.68],[.28,.59],[.24,.51],[.42,.52],[.40,.38],[.39,.29],[.38,.21],[.50,.50],[.50,.34],[.50,.24],[.50,.15],[.57,.52],[.59,.38],[.60,.29],[.61,.22],[.64,.57],[.68,.47],[.70,.40],[.72,.34]]
      .map(([x, y]) => ({ x: 0.5 + (x - 0.5) * 0.62, y }));
    const hand = (fold, dx) => {
      const h = base.map(p => ({ x: p.x + (dx || 0), y: p.y }));
      for (const m of fold || []) [0.25, 0.35, 0.3].forEach((k, j) => { h[m + 1 + j] = mix(h[m], h[0], k); });
      return h;
    };
    const SHAPES = { fist: [5, 9, 13, 17], swear: [13, 17], point: [9, 13, 17] };
    const face = (mouth, eye, yaw, roll, gape) => {
      const lm = []; for (let i = 0; i < 468; i++) { const a = i * 2.4, r = 0.10 + (i % 7) * 0.012; lm.push({ x: 0.5 + Math.cos(a) * r * 0.62, y: 0.5 + Math.sin(a) * r * 1.6 }); }
      const set = (i, x, y) => (lm[i] = { x, y });
      OVAL.forEach((i, n) => { const a = n / OVAL.length * 6.283 - 1.571; set(i, .50 + Math.cos(a) * .10, .52 + Math.sin(a) * .21); });
      set(10, .50, .31); set(9, .50, .43); set(2, .50, .58); set(152, .50, .73);
      set(234, .40, .50); set(454, .60, .50); set(1, .50 + yaw, .55);
      set(61, .50 - mouth / 2, .64); set(291, .50 + mouth / 2, .64); set(13, .50, .64 - gape / 2); set(14, .50, .64 + gape / 2);
      set(33, .43, .44 + roll); set(133, .47, .44); set(159, .45, .44 - eye); set(145, .45, .44 + eye);
      set(362, .53, .44); set(263, .57, .44 - roll); set(386, .55, .44 - eye); set(374, .55, .44 + eye);
      return lm;
    };
    let n = 0;
    const timer = setInterval(() => {
      n++;
      if (stage === "palm") {
        const g = H.phase === "gesture" ? H.todo[H.gi].key : null;
        if (g && refuse) onHand(hand(), { label: "Right" });
        else if (g === "wave") onHand(hand([], Math.sin(n / 3) * 0.09), { label: "Right" });
        else onHand(hand(SHAPES[g]), { label: "Right" });
      } else if (stage === "face") {
        const k = F.greeted && !F.until ? F.keys[F.i] : "look";
        onFace(face(k === "smile" ? .105 : .085, .012, 0, k === "tilt" ? .03 : 0, k === "ahh" ? .03 : .002));
      } else if (stage === "done" || stage === "cover") { clearInterval(timer); ORACLE.faking = false; }
    }, 60);
  }
};

boot();
