/*
 * Kachelspeicher für die Grundkarte (alle Ebenen ohne Tipp, Lösung und Rahmen).
 *
 * Die Grundkarte wird in Kacheln von KACHEL × KACHEL Pixeln gezeichnet und zwischengespeichert.
 * Ein Bild setzt nur fertige Kacheln zusammen; fehlende werden nach und nach gezeichnet, je Bild
 * nur so viele, wie in ein kleines Zeitbudget passen (die mittleren zuerst). Bis dahin stehen
 * Kacheln anderer Maßstäbe oder eine Übersicht der ganzen Karte als Platzhalter da. So friert
 * beim Zoomen und Verschieben nichts ein, auch wenn das Zeichnen auf dem Handy langsam ist.
 *
 * Maßstab der Kacheln: in Ruhe genau der aktuelle (scharf), während einer Bewegung bleibt er,
 * bis die Ansicht um mehr als ~1,4× davon abweicht – dann gibt es Kacheln im neuen Maßstab.
 */
export const KACHEL = 256; // CSS-Pixel je Kachelseite

const BUDGET_BEWEGT = 6;   // ms je Bild für neue Kacheln während Gesten und Animationen
const BUDGET_RUHIG = 14;   // ms je Bild in Ruhe

export class Kacheln {
  /**
   * @param zeichnen (ctx, ansicht { s, cx, cy }, w, h) – zeichnet die Grundkarte auf eine Fläche von
   *   w × h CSS-Pixeln (ctx in Gerätepixeln, Pixeldichte wie bei setzeDichte)
   * @param hintergrund Farbe für Flächen ohne Karte
   */
  constructor(zeichnen, hintergrund) {
    this.zeichnen = zeichnen;
    this.hintergrund = hintergrund;
    this.kacheln = new Map();  // Schlüssel → { canvas, s, i, j, stand, zuletzt }
    this.vorrat = [];          // freie Canvas zum Wiederverwenden
    this.stand = 0;            // steigt, wenn sich das Aussehen ändert (Ebenen, Pixeldichte)
    this.bild = 0;             // laufende Bildnummer (für „zuletzt benutzt“)
    this.ks = 0;               // Maßstab der Kacheln, die gerade gebraucht werden
    this.uebersicht = null;    // { canvas, s, x0, y0, stand }
    this.dpr = 1;
    this.max = 48;
  }

  setzeDichte(dpr) {
    if (dpr !== this.dpr) {
      this.dpr = dpr;
      this.veralten();
    }
  }

  /** Größe der Kartenfläche (CSS-Pixel): bestimmt, wie viele Kacheln im Speicher bleiben. */
  setzeGroesse(w, h) {
    // sichtbare Kacheln plus ein Ring drumherum, und etwas Vorrat für Platzhalter
    const n = (Math.ceil(w / KACHEL) + 3) * (Math.ceil(h / KACHEL) + 3);
    this.max = Math.max(24, Math.min(140, Math.ceil(n * 1.6)));
  }

  /** Aussehen geändert: alte Kacheln bleiben als Platzhalter, bis neue fertig sind. */
  veralten() {
    this.stand++;
  }

  /**
   * Setzt das Bild für die Ansicht v (w × h CSS-Pixel) auf ctx zusammen und zeichnet dabei fehlende
   * Kacheln im Rahmen des Zeitbudgets. → true, wenn noch Kacheln fehlen (dann bald wieder aufrufen).
   * uebersicht: { s, rahmen } – Maßstab und Kartenrahmen der Übersicht (Platzhalter für alles).
   */
  zeigen(ctx, v, w, h, { ruhig, uebersicht }) {
    const dpr = this.dpr;
    const bild = ++this.bild;
    const start = performance.now();

    // Maßstab der Kacheln: in Ruhe exakt, in Bewegung mit Spielraum
    const k = this.ks ? v.s / this.ks : 0;
    if (ruhig || !(k > 0.7 && k < 1.42)) this.ks = v.s;
    const ks = this.ks;

    // Die Übersicht gibt es immer – das erste Mal sofort, danach in Ruhe neu, wenn sie nicht mehr passt
    const u = this.uebersicht;
    const uebersichtAlt = !u || u.stand !== this.stand || u.s !== uebersicht.s || u.dpr !== dpr;
    if (!u) this.uebersichtBauen(uebersicht);

    // Gebrauchte Kacheln: die sichtbaren, in Ruhe zusätzlich ein Ring drumherum (für das nächste Verschieben)
    const T = KACHEL / ks; // Kachelbreite in Metern
    const x0 = v.cx - w / 2 / v.s, x1 = v.cx + w / 2 / v.s;
    const y0 = v.cy - h / 2 / v.s, y1 = v.cy + h / 2 / v.s;
    const ring = ruhig ? 1 : 0;
    const i0 = Math.floor(x0 / T) - ring, i1 = Math.floor(x1 / T) + ring;
    const j0 = Math.floor(y0 / T) - ring, j1 = Math.floor(y1 / T) + ring;
    const fehlend = [];
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const kachel = this.kacheln.get(this.schluessel(ks, i, j));
        if (kachel) kachel.zuletzt = bild;
        else {
          // Abstand der Kachelmitte zur Bildmitte; der Ring kommt nach allen sichtbaren
          const aussen = i < i0 + ring || i > i1 - ring || j < j0 + ring || j > j1 - ring;
          const d = Math.hypot((i + 0.5) * T - v.cx, (j + 0.5) * T - v.cy) + (aussen ? 1e9 : 0);
          fehlend.push({ i, j, d });
        }
      }
    }
    fehlend.sort((a, b) => a.d - b.d);
    const budget = ruhig ? BUDGET_RUHIG : BUDGET_BEWEGT;
    let gebaut = 0;
    for (const f of fehlend) {
      if (gebaut && performance.now() - start > budget) break;
      this.bauen(ks, f.i, f.j).zuletzt = bild;
      gebaut++;
    }
    const nochOffen = fehlend.length > gebaut;
    // Neue Übersicht erst, wenn alle Kacheln da sind und Zeit ist
    let uebersichtOffen = uebersichtAlt && !!u;
    if (uebersichtOffen && ruhig && !nochOffen && performance.now() - start < budget) {
      this.uebersichtBauen(uebersicht);
      uebersichtOffen = false;
    }

    // Zusammensetzen: Hintergrund, Übersicht, Platzhalter (die schlechtesten zuerst), dann die passenden Kacheln
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.hintergrund;
    ctx.fillRect(0, 0, Math.round(w * dpr), Math.round(h * dpr));
    const o = this.uebersicht;
    ausschnitt(ctx, o.canvas, o.x0, o.y0, o.s * o.dpr, v, w, h, dpr);
    const passend = [], andere = [];
    for (const kachel of this.kacheln.values()) {
      const t = KACHEL / kachel.s;
      if ((kachel.i + 1) * t < x0 || kachel.i * t > x1 || (kachel.j + 1) * t < y0 || kachel.j * t > y1) continue;
      if (kachel.s === ks && kachel.stand === this.stand) passend.push(kachel);
      else {
        kachel.guete = Math.abs(Math.log2(kachel.s / ks)) + (kachel.stand === this.stand ? 0 : 10);
        andere.push(kachel);
      }
    }
    andere.sort((a, b) => b.guete - a.guete);
    for (const kachel of andere) {
      kachel.zuletzt = Math.max(kachel.zuletzt, bild - 0.5);
      const t = KACHEL / kachel.s;
      ausschnitt(ctx, kachel.canvas, kachel.i * t, kachel.j * t, kachel.s * kachel.canvas.width / KACHEL, v, w, h, dpr);
    }
    // Passende Kacheln auf ganze Gerätepixel ausgerichtet, damit keine Fugen entstehen
    const f = (v.s / ks) * KACHEL * dpr;
    const ox = dpr * (w / 2 - v.cx * v.s), oy = dpr * (h / 2 - v.cy * v.s);
    for (const kachel of passend) {
      const xa = Math.round(ox + kachel.i * f), xb = Math.round(ox + (kachel.i + 1) * f);
      const ya = Math.round(oy + kachel.j * f), yb = Math.round(oy + (kachel.j + 1) * f);
      ctx.drawImage(kachel.canvas, xa, ya, xb - xa, yb - ya);
    }

    this.aufraeumen();
    return nochOffen || uebersichtOffen;
  }

  schluessel(s, i, j) {
    return `${this.stand}|${s}|${i}|${j}`;
  }

  bauen(s, i, j) {
    const c = this.vorrat.pop() || document.createElement("canvas");
    const g = Math.round(KACHEL * this.dpr);
    if (c.width !== g || c.height !== g) {
      c.width = g;
      c.height = g;
    }
    const ctx = c.getContext("2d", { alpha: false });
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.zeichnen(ctx, { s, cx: ((i + 0.5) * KACHEL) / s, cy: ((j + 0.5) * KACHEL) / s }, KACHEL, KACHEL);
    const kachel = { canvas: c, s, i, j, stand: this.stand, zuletzt: this.bild };
    this.kacheln.set(this.schluessel(s, i, j), kachel);
    return kachel;
  }

  /** Die ganze Karte in kleinem Maßstab – Platzhalter, wo (noch) keine Kachel liegt. */
  uebersichtBauen({ s, rahmen }) {
    const dpr = this.dpr;
    const w = (rahmen[2] - rahmen[0]) * s, h = (rahmen[3] - rahmen[1]) * s;
    const c = this.uebersicht?.canvas || document.createElement("canvas");
    c.width = Math.ceil(w * dpr);
    c.height = Math.ceil(h * dpr);
    const ctx = c.getContext("2d", { alpha: false });
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.zeichnen(ctx, { s, cx: (rahmen[0] + rahmen[2]) / 2, cy: (rahmen[1] + rahmen[3]) / 2 }, w, h);
    this.uebersicht = { canvas: c, s, dpr, x0: rahmen[0], y0: rahmen[1], stand: this.stand };
  }

  /** Am längsten nicht gebrauchte Kacheln wegwerfen, bis höchstens max übrig sind. */
  aufraeumen() {
    if (this.kacheln.size <= this.max) return;
    const liste = [...this.kacheln].sort((a, b) => a[1].zuletzt - b[1].zuletzt);
    for (const [schluessel, kachel] of liste) {
      if (this.kacheln.size <= this.max || kachel.zuletzt === this.bild) break;
      this.kacheln.delete(schluessel);
      if (this.vorrat.length < 8) this.vorrat.push(kachel.canvas);
      else kachel.canvas.width = kachel.canvas.height = 0; // gibt den Speicher (v. a. in Safari) sofort frei
    }
  }
}

/**
 * Zeichnet den sichtbaren Teil eines Bildes, dessen linke obere Ecke bei (mx0, my0) Kartenmetern liegt
 * und das ms Bildpixel je Meter hat. Nur der sichtbare Ausschnitt wird übertragen – wichtig bei
 * starker Vergrößerung, sonst wären die Zielrechtecke riesig.
 */
function ausschnitt(ctx, bild, mx0, my0, ms, v, w, h, dpr) {
  const ax = Math.max(v.cx - w / 2 / v.s, mx0), bx = Math.min(v.cx + w / 2 / v.s, mx0 + bild.width / ms);
  const ay = Math.max(v.cy - h / 2 / v.s, my0), by = Math.min(v.cy + h / 2 / v.s, my0 + bild.height / ms);
  if (!(ax < bx && ay < by)) return;
  ctx.drawImage(bild,
    (ax - mx0) * ms, (ay - my0) * ms, (bx - ax) * ms, (by - ay) * ms,
    dpr * ((ax - v.cx) * v.s + w / 2), dpr * ((ay - v.cy) * v.s + h / 2), dpr * (bx - ax) * v.s, dpr * (by - ay) * v.s);
}
