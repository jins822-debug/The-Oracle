// =====================================================
// The Oracle — the receipt
//   Draws the full receipt (shopping list + Nutrition Facts + pictures + reading,
//   then the wish slip) on a canvas 576 dots wide, the way an 80 mm thermal
//   head prints it, and turns it into ESC/POS bytes.
// =====================================================
const RECEIPT = (() => {
  const W = 576, PAD = 20;
  const MONO = '"DejaVu Sans Mono", Menlo, Consolas, monospace';
  const SANS = '"DejaVu Sans", "Helvetica Neue", Arial, sans-serif';
  let logo = null;

  async function ready() {
    await Promise.all(['600 44px "Cinzel"', '400 15px "Cinzel"', 'italic 500 24px "Cormorant"', '600 22px "Cormorant"'].map(f => document.fonts.load(f)));
    if (!logo) { logo = new Image(); logo.src = "logo.svg"; await logo.decode(); }
  }

  // A tall sheet of paper with a cursor (y) that moves down as things are drawn.
  function sheet(height) {
    const c = document.createElement("canvas"); c.width = W; c.height = height;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.fillStyle = "#fff"; g.fillRect(0, 0, W, height); g.fillStyle = g.strokeStyle = "#000"; g.textBaseline = "top";
    const S = { c, g, y: 16 };

    S.text = (t, x, font, align, heavy) => {
      g.font = font; g.textAlign = align || "left"; g.fillText(t, x, S.y);
      if (heavy) { g.lineWidth = heavy; g.strokeText(t, x, S.y); }
    };
    S.center = (t, font, h, heavy) => { S.text(t, W / 2, font, "center", heavy); S.y += h; };
    S.rule = (h, dash, gap) => { g.save(); g.lineWidth = h; g.setLineDash(dash || []); g.beginPath(); g.moveTo(PAD, S.y + h / 2); g.lineTo(W - PAD, S.y + h / 2); g.stroke(); g.restore(); S.y += h + (gap === undefined ? 9 : gap); };
    S.double = () => { S.rule(2, null, 2); S.rule(2); };
    S.banner = t => { g.fillRect(PAD, S.y, W - PAD * 2, 32); g.fillStyle = "#fff"; S.y += 8; S.text(t.length > 18 ? t : t.split("").join("  "), W / 2, "bold 17px " + MONO, "center"); S.y += 24; g.fillStyle = "#000"; S.y += 10; };
    S.stars = () => { S.y += 2; S.center("✦  ☾  ✦  ◈  ✦  ☽  ✦", "24px " + SANS, 34); };
    // "LABEL ........ VALUE"; value null = blacked out
    S.row = (l, r, size, bold, inkW) => {
      const f = (bold ? "bold " : "") + size + "px " + MONO;
      S.text(l, PAD, f, "left"); const lw = g.measureText(l).width; let rw;
      if (r === null) { rw = inkW || 78; g.fillRect(W - PAD - rw, S.y + 1, rw, size - 1); }
      else { S.text(r, W - PAD, f, "right"); rw = g.measureText(r).width; }
      g.save(); g.setLineDash([2, 5]); g.lineWidth = 2; g.beginPath(); g.moveTo(PAD + lw + 7, S.y + size - 4); g.lineTo(W - PAD - rw - 7, S.y + size - 4); g.stroke(); g.restore();
      S.y += Math.round(size * 1.32);
    };
    S.sub = t => { S.text(t, PAD + 40, "15px " + MONO, "left", 0.35); S.y += 20; };
    // wrapped paragraph; returns nothing, moves the cursor
    S.para = (t, font, lh, x0, x1, align, heavy) => {
      g.font = font; const words = String(t).split(/\s+/); let line = "";
      const put = s => { S.text(s, align === "center" ? (x0 + x1) / 2 : x0, font, align || "left", heavy); S.y += lh; };
      for (const w of words) { if (line && g.measureText(line + " " + w).width > x1 - x0) { put(line); line = w; } else line = line ? line + " " + w : w; }
      if (line) put(line);
    };
    S.ink = (x, w, h) => g.fillRect(x, S.y + 2, w, h);
    S.barcode = (seed, h) => {
      let x = 90, r = seed * 7919 + 13;
      while (x < W - 90) { r = (r * 9301 + 49297) % 233280; const w = 1 + Math.floor(r / 233280 * 4); g.fillRect(x, S.y, w, h); x += w + 1 + (r % 3); }
      S.y += h + 4;
    };
    S.bits = () => {
      const H = Math.min(c.height, Math.ceil(S.y + 14)), d = g.getImageData(0, 0, W, H).data, bits = new Uint8Array(W * H);
      for (let i = 0; i < W * H; i++) bits[i] = d[i * 4] < 185 ? 1 : 0;      // 185: a little heavy, prints well
      return { W, H, bits };
    };
    return S;
  }

  // ---------- numbers for the Nutrition Facts ----------
  // Real: hesitation, obedience, smiled. The rest are simple formulas over what was measured.
  function facts(M) {
    const clamp = (v, a, b) => Math.max(a, Math.min(b, Math.round(v)));
    const obed = M.orders ? Math.round(M.obeyed / M.orders * 100) : 0;
    const ir = M.indexRing || 1, away = M.away || 0, moved = M.moved || 0, blinks = M.blinks || 0;
    return {
      certainty: clamp(4 + (ir * 37 + (M.totalS || 0)) % 9, 3, 12),
      hesitation: clamp((M.showS || 0) * 6, 1, 99),
      obedience: obed,
      smiled: M.smileObeyed ? 100 : 0,
      doubt: clamp(8 + away * 13 + moved * 9 + blinks * 2 + (M.tiltObeyed ? 11 : 0), 5, 96),
      hope: clamp((ir - 0.8) * 60, 2, 40),
      freeWill: 100 - obed
    };
  }

  // ---------- the customer copy ----------
  function top(M, R, no, palm, face) {
    const S = sheet(6200), g = S.g, F = facts(M), d = new Date(), z = n => String(n).padStart(2, "0");
    const date = z(d.getMonth() + 1) + "/" + z(d.getDate()) + "/" + d.getFullYear() + " " + z(d.getHours()) + ":" + z(d.getMinutes());
    const num = String(no).padStart(4, "0");

    g.drawImage(logo, (W - 330) / 2, S.y, 330, 300); S.y += 298;
    S.center("THE ORACLE", '600 46px "Cinzel"', 54, 0.7);
    S.center("We read you, so you don't have to.", 'italic 500 23px "Cormorant"', 30, 0.6);
    S.stars();
    S.center("FORTUNE SHOP · EST. 2026 · STORE #0001", "15px " + MONO, 20, 0.3);
    S.center("Open whenever you are looking", "15px " + MONO, 28, 0.3);
    S.banner("CUSTOMER COPY");
    S.row("READING NO.", num, 15, true); S.row("DATE", date, 15); S.row("CASHIER", "THE MACHINE", 15); S.row("CUSTOMER", "YOU, PROBABLY", 15);
    S.y += 4; S.double();
    S.text("QTY ITEM", PAD, "bold 19px " + MONO); S.text("READ", W - PAD, "bold 19px " + MONO, "right"); S.y += 28; S.rule(2);

    // what was bought: a palm reading, a face reading, or both (a skipped one is printed as not sold)
    const palmOn = !!M.hand, faceOn = !!M.courts, yn = ok => ok ? "YES" : "NO";
    const blinks = M.blinks || 0, away = M.away || 0;
    if (palmOn) {
      S.row(" 1  PALM READING, " + M.hand.toUpperCase(), M.holdS.toFixed(1) + " s", 19);
      S.sub("offered after " + M.showS + " s");
      S.sub(M.moved ? "moved " + M.moved + "x when told to hold still" : "held still when told to");
      for (const q of M.gestures || []) S.sub(q.label.toLowerCase() + ": " + (q.obeyed ? "YES, in " + q.s + " s" : "NO"));
      S.sub("@ 1 FOR YOUR TRUST");
    } else { S.row(" 0  PALM READING", "NOT SOLD", 19); S.sub("you kept your hand to yourself. noted."); }
    if (faceOn) {
      S.row(" 1  FACE READING", null, 19);
      S.sub("smiled when asked: " + (M.smileObeyed ? "YES, in " + M.smileS + " s" : "NO"));
      S.sub("stopped when asked: " + yn(M.stopObeyed));
      if (M.extra === "tilt") S.sub("tilted head, doubting: " + yn(M.tiltObeyed));
      if (M.extra === "ahh") S.sub("opened wide, said ahh: " + yn(M.ahhObeyed));
    } else { S.row(" 0  FACE READING", "NOT SOLD", 19); S.sub("you stayed hidden. I looked anyway."); }
    S.row(" " + ((blinks + away) || "?") + "  THINGS YOU DID NOT GIVE", null, 19, false, 46);
    S.sub("blinks " + blinks + " · glances away " + away);
    S.ink(PAD + 40, 230, 15); S.y += 24;

    S.rule(2, [7, 5]);
    S.row("SUBTOTAL", ((palmOn ? 1 : 0) + (faceOn ? 1 : 0) + blinks + away) + " ITEMS", 19);
    S.row("ATTENTION TAX 12%", Math.round(M.totalS) + " s", 19);
    S.row("MEMBER DISCOUNT", "NONE", 19);
    S.rule(2);
    S.row("TOTAL", "1 PERSON", 27, true); S.y += 2;
    S.rule(2);
    S.row("PAID WITH", "YOURSELF", 19); S.row("CHANGE DUE", "0.00", 19); S.row("APPROVAL CODE", "NOT REQUIRED", 15);
    S.stars();

    // ---- Nutrition Facts ----
    const bx = PAD, bw = W - PAD * 2, x0 = bx + 12, x1 = bx + bw - 12, y0 = S.y;
    const line = (l, r, o) => {            // o: {bold, indent, ink}
      o = o || {}; g.fillRect(x0, S.y, x1 - x0, 1); S.y += 4;
      const xi = x0 + (o.indent ? 22 : 0);
      if (o.bold) { S.text(o.bold, xi, "bold 17px " + SANS); const w = g.measureText(o.bold).width; S.text((l.charAt(0) === "," ? "" : " ") + l, xi + w, "17px " + SANS, "left", 0.3); }
      else S.text(l, xi, "17px " + SANS, "left", 0.3);
      if (o.ink) g.fillRect(x1 - o.ink, S.y + 1, o.ink, 17); else S.text(r, x1, "bold 17px " + SANS, "right");
      S.y += 23;
    };
    S.y += 6; S.text("Nutrition Facts", x0, "900 41px " + SANS, "left", 1.2); S.y += 46;
    S.text("1 serving per visitor", x0, "17px " + SANS, "left", 0.3); S.y += 23;
    S.text("Serving size", x0, "bold 17px " + SANS); S.text("1 human (you)", x1, "bold 17px " + SANS, "right"); S.y += 25;
    g.fillRect(x0, S.y, x1 - x0, 9); S.y += 13;
    S.text("Amount per reading", x0, "bold 14px " + SANS); S.y += 18;
    S.text("Certainty", x0, "900 24px " + SANS, "left", 0.6); S.y -= 14; S.text(String(F.certainty), x1, "900 44px " + SANS, "right", 0.8); S.y += 48;
    g.fillRect(x0, S.y, x1 - x0, 5); S.y += 8;
    S.text("% of You*", x1, "bold 14px " + SANS, "right"); S.y += 19;
    line(palmOn ? M.showS + " s" : "not measured", F.hesitation + "%", { bold: "Hesitation" });
    line("of which regret", "", { indent: true, ink: 70 });
    line(M.obeyed + " of " + M.orders + " orders", F.obedience + "%", { bold: "Obedience" });
    line(faceOn ? "Smiled when asked" : "Smile, not shown", F.smiled + "%", { indent: true });
    line("", F.doubt + "%", { bold: "Doubt" });
    line("trace amounts", F.hope + "%", { bold: "Hope" });
    line("", F.freeWill < 1 ? "<1%" : F.freeWill + "%", { bold: "Free Will" });
    line("Includes 0 g Added Choice", "0%", { indent: true });
    line(", added", "", { bold: "Future", ink: 104 });
    g.fillRect(x0, S.y, x1 - x0, 9); S.y += 14;
    S.para("* Percent values are based on people like you.", "13px " + SANS, 17, x0, x1, "left", 0.3);
    S.para("INGREDIENTS: " + [palmOn && "one " + M.hand + " hand", faceOn && "one face"].filter(Boolean).join(", ") + ", " + Math.round(M.totalS) + " seconds, " + blinks + " blinks, and less than 2% of what you meant to show.", "13px " + SANS, 17, x0, x1, "left", 0.3);
    S.text("CONTAINS: you.", x0, "bold 13px " + SANS); S.text(" May contain traces of other visitors.", x0 + g.measureText("CONTAINS: you.").width, "13px " + SANS, "left", 0.3); S.y += 24;
    g.lineWidth = 3; g.strokeRect(bx + 1.5, y0 + 1.5, bw - 3, S.y - y0 - 3); S.y += 14;

    // ---- the reading: picture, then words ----
    S.banner("YOUR READING");
    // picture on one side, words on the other; the next figure swaps sides
    const figure = (img, left, no2, head, legend, body) => {
      const size = img.width, gap = 16, yTop = S.y + 6;
      const ix = left ? PAD : W - PAD - size, tx0 = left ? PAD + size + gap : PAD, tx1 = left ? W - PAD : W - PAD - size - gap;
      g.imageSmoothingEnabled = false; g.drawImage(img, ix, yTop);
      g.lineWidth = 2; g.strokeRect(ix - 1, yTop - 1, size + 2, size + 2);
      S.y = yTop + size + 6; g.font = "12px " + MONO;
      S.para(legend, "12px " + MONO, 16, ix, ix + size, "center", 0.3);
      const picBottom = S.y;
      S.y = yTop - 2;
      S.para(no2, '400 12.5px "Cinzel"', 17, tx0, tx1, "left", 0.5); S.y += 2;
      S.para(head, '600 20px "Cinzel"', 24, tx0, tx1, "left", 0.6); S.y += 4;
      S.para(body, '600 21px "Cormorant"', 23, tx0, tx1, "left", 0.6);
      S.y = Math.max(S.y, picBottom) + 20;
    };
    let fig = 0;
    if (palm && R.hand) figure(palm, fig++ % 2 === 0, "FIG. " + fig + " — WHAT YOU SHOWED", M.hand.charAt(0).toUpperCase() + M.hand.slice(1) + " hand, open", "A heart · B head · C life index/ring " + M.indexRing, R.hand);
    if (face && R.face) figure(face, fig++ % 2 === 0, "FIG. " + fig + " — WHAT I TOOK", "Face, withheld", "I " + M.courts[0] + "% · II " + M.courts[1] + "% · III " + M.courts[2] + "%", R.face);

    const vy = S.y; S.y += 12;
    S.center("THE ORACLE HAS DECIDED", '400 15px "Cinzel"', 26, 0.6);
    S.para(R.verdict, 'italic 500 25px "Cormorant"', 30, PAD + 16, W - PAD - 16, "center", 0.7); S.y += 4;
    g.font = 'italic 500 25px "Cormorant"'; const tw = g.measureText("The rest is ").width;
    S.text("The rest is", W / 2 - (tw + 170) / 2, 'italic 500 25px "Cormorant"', "left", 0.7); g.fillRect(W / 2 - (tw + 170) / 2 + tw, S.y + 4, 170, 22); S.y += 40;
    g.lineWidth = 2; g.strokeRect(PAD + 1, vy, W - PAD * 2 - 2, S.y - vy); S.y += 14;

    const cy = S.y; S.y += 10;
    S.center("✂ SAVE ON YOUR NEXT READING ✂", "bold 19px " + MONO, 26);
    S.center("Come back and I will already know you.", "15px " + MONO, 20, 0.3);
    const t2 = new Date(d.getTime() + 864e5);
    S.center("Valid until " + z(t2.getMonth() + 1) + "/" + z(t2.getDate()) + "/" + t2.getFullYear() + " " + z(d.getHours()) + ":" + z(d.getMinutes()) + ". This paper fades.", "15px " + MONO, 26, 0.3);
    g.save(); g.setLineDash([7, 5]); g.lineWidth = 2; g.strokeRect(PAD + 1, cy, W - PAD * 2 - 2, S.y - cy); g.restore(); S.y += 16;

    S.barcode(no, 64);
    S.center(num + " " + z(d.getMonth() + 1) + z(d.getDate()) + " " + d.getFullYear() + " " + z(d.getHours()) + z(d.getMinutes()) + " 0001", "13px " + MONO, 24, 0.3);
    S.rule(2, [7, 5]);
    S.center("THANK YOU FOR BEING READ", "bold 19px " + MONO, 26);
    S.center("NO REFUNDS · NO RETURNS · NO APPEALS", "15px " + MONO, 20, 0.3);
    S.center("Please keep this copy. I am keeping mine.", "15px " + MONO, 22, 0.3);
    S.center("COME AGAIN · I WILL ALREADY KNOW YOU", "bold 15px " + MONO, 24);
    S.stars();
    S.center("▲  KEEP THIS PART · TEAR AT THE CUT  ▲", "bold 16px " + MONO, 22);
    return S.bits();
  }

  // ---------- the merchant copy: one wish ----------
  function bottom(no) {
    const S = sheet(900), g = S.g, num = String(no).padStart(4, "0");
    S.y = 0; g.fillRect(0, 0, W, 34); g.fillStyle = "#fff"; S.y = 8; S.text("▼  THIS PART IS NOT YOURS  ▼", W / 2, "bold 17px " + MONO, "center"); g.fillStyle = "#000"; S.y = 48;
    const y0 = 34;
    S.banner("MERCHANT COPY · RETURN TO THE ORACLE");
    S.center("ONE WISH", '600 34px "Cinzel"', 42, 0.7);
    S.center("The reading was free. This is how you pay.", 'italic 500 23px "Cormorant"', 34, 0.6);
    S.double();
    S.row("READING NO.", num, 15, true); S.row("AMOUNT DUE", "1 WISH", 15, true); S.y += 2; S.rule(2);
    S.para("Write one wish below. Do not show it to anyone. Fold once and return it to The Oracle.", "15px " + MONO, 20, PAD + 14, W - PAD - 14, "left", 0.3);
    for (let i = 0; i < 4; i++) { S.y += 44; g.fillRect(PAD + 14, S.y, W - PAD * 2 - 28, 2); }
    S.y += 40; S.text("X", PAD + 14, "bold 30px " + MONO); g.fillRect(PAD + 42, S.y + 28, W - PAD * 2 - 56, 2); S.y += 36;
    S.text("SIGNATURE OF THE PERSON WHO WAS READ", PAD + 14, "13px " + MONO, "left", 0.3); S.y += 30;
    g.save(); g.translate(W / 2, S.y + 20); g.rotate(-0.07); g.lineWidth = 3; g.strokeRect(-86, -18, 172, 36); g.font = "bold 19px " + MONO; g.textAlign = "center"; g.fillText("R E C E I V E D", 0, -10); g.restore(); S.y += 52;
    S.para("By returning this slip you agree that your wish may be read, kept, compared with the wishes of people like you, and used to improve future readings. Wishes are non-refundable. The Oracle does not grant wishes. It only reads them.", "13px " + MONO, 17, PAD + 14, W - PAD - 14, "left", 0.3);
    S.y += 8; S.barcode(no + 1000, 48); S.center("W-" + num, "13px " + MONO, 22, 0.3);
    // hatched edges, so it reads as a separate ticket
    const h = S.y + 6;
    for (const x of [0, W - 14]) { g.save(); g.beginPath(); g.rect(x, y0, 14, h - y0); g.clip(); g.lineWidth = 5; for (let k = -20; k < h + 20; k += 14) { g.beginPath(); g.moveTo(x - 4, y0 + k + 18); g.lineTo(x + 18, y0 + k - 4); g.stroke(); } g.restore(); }
    return S.bits();
  }

  // ---------- 1-bit pictures → ESC/POS ----------
  function escpos(parts) {            // parts: bits objects, or "partial" / "full"
    const out = [new Uint8Array([0x1b, 0x40, 0x1b, 0x61, 0x00])];
    for (const p of parts) {
      if (p === "partial") { out.push(new Uint8Array([0x1d, 0x56, 0x42, 0x00])); continue; }
      if (p === "full") { out.push(new Uint8Array([0x1d, 0x56, 0x41, 0x00])); continue; }
      const wb = p.W / 8;
      for (let y0 = 0; y0 < p.H; y0 += 128) {
        const rows = Math.min(128, p.H - y0), band = new Uint8Array(8 + wb * rows);
        band.set([0x1d, 0x76, 0x30, 0x00, wb & 255, wb >> 8, rows & 255, rows >> 8]);
        for (let y = 0; y < rows; y++) for (let x = 0; x < p.W; x++) if (p.bits[(y0 + y) * p.W + x]) band[8 + y * wb + (x >> 3)] |= 0x80 >> (x & 7);
        out.push(band);
      }
    }
    const all = new Uint8Array(out.reduce((s, p) => s + p.length, 0)); let o = 0;
    for (const p of out) { all.set(p, o); o += p.length; }
    return all;
  }

  async function build(M, R, no, palm, face) {
    await ready();
    const a = top(M, R, no, palm, face), b = bottom(no);
    return { top: a, bottom: b, bytes: escpos([a, "partial", b, "full"]) };
  }

  // for the screen (and for a laptop with no printer): both parts as one picture
  function preview(job) {
    const gap = 26, c = document.createElement("canvas"); c.width = W; c.height = job.top.H + gap + job.bottom.H;
    const g = c.getContext("2d"); g.fillStyle = "#3a305e"; g.fillRect(0, 0, c.width, c.height);
    let y = 0;
    for (const p of [job.top, job.bottom]) {
      const im = g.createImageData(W, p.H);
      for (let i = 0; i < p.bits.length; i++) { const v = p.bits[i] ? 22 : 250; im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = v; im.data[i * 4 + 3] = 255; }
      g.putImageData(im, 0, y); y += p.H + gap;
    }
    return c;
  }

  return { build, preview, facts };
})();
