#!/usr/bin/env python3
# =====================================================
# The Oracle — hand and face: local server (port 8010)
#   serves the page, and
#   POST /api/print   raw ESC/POS bytes → the receipt printer (/dev/usb/lp0)
#   POST /api/reading the measurements → words from the local model (Ollama, asked three times: hand, face, verdict), plus a visitor number.
#                     Saved to last_scan.json: numbers and words only.
#   POST /api/shot    takes a picture of the Pi's screen (the result page)      -> saved/NNNN-...-screen.png
#   POST /api/save    the receipt exactly as printed, sent by the page as a JPG -> saved/NNNN-...-receipt.jpg
#                     Only the last 3 of each are kept; older ones are deleted.
# Usage:  python3 serve.py
# =====================================================
import base64, glob, http.server, socketserver, json, os, random, re, subprocess, threading, time, urllib.request

PORT = 8010
PRINTER = "/dev/usb/lp0"
HERE = os.path.dirname(os.path.abspath(__file__))
OLLAMA = "http://127.0.0.1:11434"
# The Pi has four processor cores. The model gets three; the fourth is left to the browser that draws the screen,
# because when the two fight over the same core, the model slows down far more than it gains.
THREADS = int(os.environ.get("ORACLE_THREADS", "3"))
PREFER = [os.environ.get("ORACLE_MODEL", ""), "gemma3:4b", "qwen2.5:3b", "qwen2.5:1.5b"]   # first one installed wins

SYSTEM = (
    "You are THE ORACLE, a fortune teller. One person stands in front of you and you speak only to them, always as 'you' and 'your'. "
    "You are certain, a little teasing, never cruel. You state everything as plain fact: never 'likely', 'may', 'might', 'perhaps', 'suggests', 'seems' or 'could'. "
    "You speak in concrete, everyday things (a door, a coat, a train, a name), not in abstractions like 'cosmos' or 'decision-making process'. You never ask questions, never mention numbers or percentages, "
    "never mention machines, scans, data or AI, and never talk about anyone as 'he', 'she', 'they' or 'your friend' unless the prediction needs another person."
)

THEMES = ["money that is owed", "a journey", "a letter or message", "an old friend", "a closed door", "a promise", "sleep and dreams",
          "a stranger", "avoided work", "a secret", "a small lost object", "an invitation", "a rival", "a house or a room",
          "a regretted remark", "a gift", "a forgotten name", "a choice between two people", "a habit", "a place near water",
          "a phone call", "a shared meal", "a debt of kindness", "an apology", "a change of plans", "something found by accident"]
WHENS = ["within three days", "before the week is over", "within nine days", "before the next full moon", "within a month", "before the season changes",
         "on a Tuesday soon", "before your next birthday", "within forty days", "the next time it rains"]

YOU = [(r"\bthe visitor's\b", "your"), (r"\bthe visitor (is|was)\b", "you are"), (r"\bthe visitor has\b", "you have"), (r"\bthe visitor\b", "you"),
       (r"\bthey are\b", "you are"), (r"\bthey're\b", "you are"), (r"\bthey have\b", "you have"), (r"\bthey\b", "you"),
       (r"\bthemselves\b", "yourself"), (r"\bthem\b", "you"), (r"\btheirs\b", "yours"), (r"\btheir\b", "your")]
FUTURE = re.compile(r"\b(will|won't|shall|soon|tomorrow|before|within|next|is coming|are coming|going to|about to)\b", re.I)


def tidy(s, words=34):
    """One sentence from the model, made fit to print: plain, spoken to 'you', a single sentence, not too long."""
    s = re.sub(r"[*_#\"`\u201c\u201d]+", "", " ".join(str(s).split())).strip(" -\u2013\u2014:")
    for pat, rep in YOU:
        s = re.sub(pat, lambda m, rep=rep: rep.capitalize() if m.group(0)[0].isupper() else rep, s, flags=re.I)
    end = re.search(r"[.!?](\s|$)", s[30:])            # keep the first sentence only (small models like to go on)
    if end:
        s = s[:30 + end.start() + 1]
    if len(s.split()) > words:                          # still too long: stop at a comma or a word
        s = " ".join(s.split()[:words])
        s = s[:s.rfind(",")] if s.rfind(",") > len(s) * 0.6 else s
    s = s.rstrip(" ,;:-\u2013\u2014")
    if s and s[-1] not in ".!\u2026":
        s = s.rstrip("?") + "."
    return s[:1].upper() + s[1:]


KEEP = 3   # how many of the latest screens, and of the latest receipts, stay in the folder "saved"


def prune(folder):
    """Older pictures are deleted, so the folder never holds more than the last KEEP visitors."""
    for kind in ("-screen.", "-receipt."):
        files = sorted((f for f in os.listdir(folder) if kind in f), key=lambda f: os.path.getmtime(os.path.join(folder, f)))
        for f in files[:-KEEP]:
            os.remove(os.path.join(folder, f))


def next_number():
    path = os.path.join(HERE, "reading_no.txt")
    try:
        n = int(open(path).read().strip()) + 1
    except Exception:
        n = 1
    open(path, "w").write(str(n))
    return n


def pick_model():
    with urllib.request.urlopen(OLLAMA + "/api/tags", timeout=2) as r:
        names = [m["name"] for m in json.load(r).get("models", [])]
    for want in PREFER:
        if want and want in names:
            return want
    return names[0] if names else None


def say(model, ask, tries=2):
    """One part of the reading. The model fills in a small form (JSON), one sentence per line of the form, each with its
    first words given. That keeps a small model short and on the subject, so it is quick and rarely has to be asked twice.
    Returns the words, and a note for last_scan.json: what the model wrote, how many tries, how many seconds."""
    lines = "\n".join('- "%s": ONE sentence of 12 to 22 words that begins with the words "%s" and %s' % (k, start, what) for k, start, what in ask["form"])
    question = ("Your notes on the person in front of you:\n%s\n\nSpeak to this person. Write exactly these sentences:\n%s\n"
                "Answer with JSON only.") % (ask["notes"], lines)
    schema = {"type": "object", "properties": {k: {"type": "string"} for k, _, _ in ask["form"]}, "required": [k for k, _, _ in ask["form"]]}
    best, t0, raw = {}, time.time(), ""
    for n in range(tries):
        body = json.dumps({"model": model, "stream": False, "keep_alive": "2h", "format": schema,
                           "options": {"num_thread": THREADS, "temperature": 0.9 + 0.15 * n, "top_p": 0.95, "repeat_penalty": 1.1,
                                       "seed": random.randrange(1 << 30), "num_predict": 170},
                           "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": question}]}).encode()
        req = urllib.request.Request(OLLAMA + "/api/chat", data=body, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = json.load(r)["message"]["content"]
        try:
            got = json.loads(raw)
        except Exception:                               # cut off before the last quote: take the lines that are there
            got = {k: v.encode().decode("unicode_escape", "ignore") for k, v in re.findall(r'"(\w+)"\s*:\s*"((?:[^"\\]|\\.)*)', raw)}
        ok = True
        for k, start, what in ask["form"]:
            text = tidy(got.get(k) or "") if isinstance(got, dict) else ""
            good = len(text.split()) >= 7 and (k not in ("prediction", "event", "response") or FUTURE.search(text))
            if good or (len(text.split()) >= 7 and k not in best):
                best[k] = text
            ok = ok and good
        if ok:
            break
    words = " ".join(best[k] for k, _, _ in ask["form"] if best.get(k))
    return words, {"wrote": raw, "tries": n + 1, "seconds": round(time.time() - t0, 1)}


def questions(m, only=None):
    """The parts the Oracle is asked for (hand, face, verdict), built from this visitor's own measurements (put into words,
    not numbers) plus a subject and a deadline drawn at random, so no two readings come out the same.
    A visitor may have skipped the palm or the face: then that part is simply not asked for."""
    themes, whens = random.sample(THEMES, 3), [w[:1].upper() + w[1:] for w in random.sample(WHENS, 3)]
    want = lambda k: (not only) or k in only
    out = {}
    if want("hand") and m.get("hand"):
        letter, line = random.choice([("A", "the heart line"), ("B", "the head line"), ("C", "the life line")])
        ir, spread, moved, show = m.get("indexRing") or 1, m.get("spreadDeg") or 0, m.get("moved") or 0, m.get("showS") or 0
        notes = [
            "- They offered their %s hand %s." % (m.get("hand"), "at once, without hesitating" if show < 2 else "after hesitating for a few seconds" if show < 6 else "only after a long hesitation"),
            "- Their index finger is %s their ring finger." % ("clearly longer than" if ir > 1.03 else "clearly shorter than" if ir < 0.97 else "almost exactly as long as"),
            "- They held their fingers %s." % ("spread wide apart" if spread >= 40 else "close together, guarded" if spread < 25 else "loosely apart"),
            "- Told to hold still, they %s." % ("did not move at all" if not moved else "could not keep still")]
        dares = {"fist": ("make a fist and hide their palm", "closed it at once", "kept it open"),
                 "swear": ("raise two fingers and swear to believe you", "swore", "would not swear"),
                 "point": ("point at whoever is to blame", "pointed straight at you", "blamed nobody"),
                 "wave": ("wave goodbye to their secrets", "waved them away", "kept them")}
        for g in m.get("gestures") or []:
            if g.get("key") in dares:
                ask, yes, no = dares[g["key"]]
                notes.append("- Asked to %s, they %s." % (ask, yes if g.get("obeyed") else no))
        notes.append("- On their palm, line %s (%s) is the one that stands out." % (letter, line))
        out["hand"] = {"notes": "\n".join(notes),
            "form": [("character", "You", "says what kind of person they are, judging by one of the notes above."),
                     ("palm", "Line %s" % letter, "says what this line on their palm reveals about how they live or love or think."),
                     ("prediction", whens[0], "foretells one specific event about %s that will happen to them; use 'you will'." % themes[0])]}
    if want("face") and m.get("courts"):
        courts = m.get("courts")
        big = courts.index(max(courts))
        court = ["Court I", "Court II", "Court III"][big]
        asked = [("to smile", "smiled almost at once" if (m.get("smileS") or 9) < 1.5 else "smiled after a pause" if m.get("smileObeyed") else "refused to smile"),
                 ("to stop smiling", "stopped instantly" if m.get("stopObeyed") else "kept smiling")]
        if m.get("extra") == "tilt":
            asked.append(("to tilt your head as if you doubted me", "tilted it, doubting" if m.get("tiltObeyed") else "kept it straight, showing no doubt"))
        if m.get("extra") == "ahh":
            asked.append(("to open wide and say ahh", "opened wide like a patient" if m.get("ahhObeyed") else "kept their lips sealed"))
        what, did = random.choice(asked)
        out["face"] = {"notes": "\n".join([
            "- A face is read in three courts: court I is the forehead (thought), court II the middle of the face (will), court III the jaw and chin (endurance).",
            "- On this face %s, %s, is the largest." % (court.replace("Court", "court"), ["the forehead", "the middle of the face", "the jaw and chin"][big]),
            "- Asked %s, they %s." % (what.replace("your", "their").replace("you doubted me", "they doubted you"), did),
            "- They %s and %s." % ("never blinked" if not m.get("blinks") else "blinked often" if m.get("blinks") > 4 else "blinked a little",
                                  "never looked away" if not m.get("away") else "kept looking away")]),
            "form": [("court", court, "says what this largest court reveals about their character."),
                     ("order", "When I asked you " + what, "says what their reaction gives away about them."),
                     ("prediction", whens[1], "foretells one specific event about %s that will happen to them; use 'you will'." % themes[1])]}
    if want("verdict"):
        obeyed, orders = m.get("obeyed") or 0, m.get("orders") or 1
        bought = " and ".join(["a %s reading" % k for k in (m.get("took") or ["palm", "face"])])
        out["verdict"] = {"notes": "- They came into your shop for %s.\n- Of your %s requests they went along with %s: %s." % (
                              bought, orders, obeyed, "completely obedient" if obeyed == orders else "mostly obedient, with one refusal" if obeyed == orders - 1 else "stubborn, hard to command"),
                          "form": [("event", whens[2], "states as a fact one thing about %s that will happen to them; use 'you will' or 'will'." % themes[2]),
                                   ("response", "You will", "says what they will do about it, given how obedient or stubborn they are.")]}
    return out


def ask_oracle(m, only=None):
    """Returns {hand, face, verdict, source}, every word written by the local model ("only" = just some of the three parts).
    Fields are missing only when the model cannot be reached; then the page falls back on its built-in text."""
    out, raw = {}, {}
    try:
        model = pick_model()
        if not model:
            return out
        out["source"] = model
        for key, ask in questions(m, only).items():
            text, raw[key] = say(model, ask)
            if text:
                out[key] = text
    except Exception as e:
        print("oracle model unavailable:", e, flush=True)
    out["raw"] = raw                    # kept in last_scan.json, to see exactly what the model wrote and how long it took
    return out


def warm_up():
    """Load the model into memory when the server starts, so the first visitor does not wait for it."""
    try:
        model = pick_model()
        if model:
            body = json.dumps({"model": model, "keep_alive": "2h", "stream": False, "messages": [{"role": "user", "content": "hello"}],
                               "options": {"num_thread": THREADS, "num_predict": 1}}).encode()
            urllib.request.urlopen(urllib.request.Request(OLLAMA + "/api/chat", data=body, headers={"Content-Type": "application/json"}), timeout=120).read()
    except Exception as e:
        print("could not warm up the model:", e, flush=True)


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        data = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if self.path == "/api/print":
            try:
                # the printer is usually /dev/usb/lp0, but after being unplugged and plugged back in it can come up as lp1, lp2…
                ports = sorted(glob.glob("/dev/usb/lp*")) or [PRINTER]
                with open(ports[0], "wb", buffering=0) as lp:
                    for i in range(0, len(data), 4096):
                        lp.write(data[i:i + 4096])
                self.send_json({"printed": True, "bytes": len(data), "port": ports[0]})
            except FileNotFoundError:
                with open(os.path.join(HERE, "last_slip.bin"), "wb") as f:
                    f.write(data)
                self.send_json({"printed": False, "reason": "printer not connected"})
            except PermissionError:
                self.send_json({"printed": False, "reason": "no permission for the printer, see README"})
            except Exception as e:
                self.send_json({"printed": False, "reason": str(e)})
            return
        if self.path == "/api/reading":
            try:
                m = json.loads(data or b"{}")
            except Exception:
                self.send_json({"error": "bad JSON"}, 400)
                return
            # The page asks twice: first for the hand alone (as soon as the hand is scanned, while the visitor
            # is still busy with the face), then for the face and the verdict, handing back the hand's words.
            only, have = m.pop("_only", None), m.pop("_have", None) or {}
            out = ask_oracle(m, only)
            if only and "verdict" not in only:
                self.send_json(out)
                return
            for key in ("hand", "face", "verdict"):
                if key not in out and have.get(key):
                    out[key] = have[key]
            out["raw"].update(have.get("raw") or {})
            out["no"] = next_number()
            with open(os.path.join(HERE, "last_scan.json"), "w") as f:
                json.dump({"no": out["no"], "measured": m, "reading": out}, f, indent=2)
            out.pop("raw", None)
            self.send_json(out)
            return
        if self.path in ("/api/shot", "/api/save"):
            # keep what the visitor saw and what was printed, as JPG files in the folder "saved"
            try:
                j = json.loads(data or b"{}")
                folder = os.path.join(HERE, "saved")
                os.makedirs(folder, exist_ok=True)
                if j.get("tag"):
                    # A picture of every screen of one visit, for documentation. Only while the file "tour.on" exists
                    # (make it with:  touch ~/oracle-see/tour.on ). It switches itself off after the goodbye screen.
                    flag = os.path.join(HERE, "tour.on")
                    if not os.path.exists(flag):
                        self.send_json({"saved": False})
                        return
                    tour = os.path.join(folder, "tour")
                    os.makedirs(tour, exist_ok=True)
                    tag = re.sub(r"[^a-z0-9-]", "", str(j["tag"]).lower())[:40]
                    env = dict(os.environ)
                    env.setdefault("XDG_RUNTIME_DIR", "/run/user/%d" % os.getuid())
                    env.setdefault("WAYLAND_DISPLAY", "wayland-0")
                    subprocess.run(["grim", os.path.join(tour, tag + ".png")], env=env, check=True, timeout=10)
                    if tag.startswith("13"):
                        os.remove(flag)
                    self.send_json({"saved": "tour/" + tag + ".png"})
                    return
                stem = os.path.join(folder, "%04d-%s" % (int(j.get("no") or 0), time.strftime("%Y%m%d-%H%M%S")))
                if self.path == "/api/save":
                    with open(stem + "-receipt.jpg", "wb") as f:
                        f.write(base64.b64decode(j["jpg"].split(",", 1)[1]))
                    self.send_json({"saved": os.path.basename(stem) + "-receipt.jpg"})
                else:
                    env = dict(os.environ)
                    env.setdefault("XDG_RUNTIME_DIR", "/run/user/%d" % os.getuid())
                    env.setdefault("WAYLAND_DISPLAY", "wayland-0")
                    # this Pi's grim cannot write JPG, so the screen is kept as a PNG
                    subprocess.run(["grim", stem + "-screen.png"], env=env, check=True, timeout=10)
                    self.send_json({"saved": os.path.basename(stem) + "-screen.png"})
                prune(folder)
            except Exception as e:
                print("could not save:", e, flush=True)
                self.send_json({"saved": False, "reason": str(e)})
            return
        if self.path == "/api/quit":
            # the Desktop button: close the full-screen browser, then stop this server
            self.send_json({"bye": True})
            def leave():
                subprocess.call(["pkill", "-f", "chromium"])
                os._exit(0)
            threading.Timer(0.5, leave).start()
            return
        self.send_json({"error": "not found"}, 404)


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    allow_reuse_address = True
    daemon_threads = True


if __name__ == "__main__":
    os.chdir(HERE)
    threading.Thread(target=warm_up, daemon=True).start()
    with Server(("", PORT), Handler) as httpd:
        print("The Oracle (hand and face) is at http://localhost:%d   Ctrl+C to stop" % PORT)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
