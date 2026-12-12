/*
 * Kachelspeicher für die Grundkarte (alle Ebenen ohne Tipp, Lösung und Rahmen).
 *
 * Die Grundkarte wird in Kacheln von KACHEL × KACHEL Pixeln gezeichnet. Ein Bild setzt nur fertige
 * Kacheln zusammen; fehlende werden nach und nach gezeichnet (die mittleren zuerst). Bis dahin stehen
 * Kacheln anderer Maßstäbe oder eine Übersicht der ganzen Karte als Platzhalter da.
 *
 * Jede Kachel ist eine eigene Canvas, die auf der CPU fertig gezeichnet wird (willReadFrequently).
 * Wichtig für Handys: Chrome zeichnet eine Canvas auf der Grafikkarte sonst erst später und
 * gebündelt – die Zeitmessung hier sähe dann fast nichts, ließe viele Kacheln auf einmal durch, und
 * die Grafikkarte stünde danach für Hunderte Millisekunden still. So ist die gemessene Zeit echt.
 * Bewusst ohne ImageBitmap und ohne wiederverwendete Zeichenflächen: auf manchen Android-Geräten
 * zeigten sich damit Streifen mit fremdem Bildinhalt.
 *
 * Maßstab der Kacheln: in Ruhe genau der aktuelle (scharf), während einer Bewegung bleibt er,
 * bis die Ansicht um mehr als ~1,7× davon abweicht – dann gibt es Kacheln im neuen Maßstab.
 * Während einer Geste wird eine Kachel nur gezeichnet, wenn sie nach bisheriger Erfahrung ins
 * Budget passt – auf langsamen Handys sonst nur gelegentlich eine, damit das Bild flüssig bleibt.
 */
export const KACHEL = 256; // CSS-Pixel je Kachelseite

const BUDGET_BEWEGT = 5;    // ms je Bild für neue Kacheln während Gesten und Animationen
const BUDGET_RUHIG = 12;    // ms je Bild in Ruhe
const MAX_BEWEGT = 1;       // höchstens so viele neue Kacheln je Bild während Gesten …
const MAX_RUHIG = 3;        // … und in Ruhe – egal, was die Zeitmessung sagt
const ABSTAND_BEWEGT = 250; // ms: in Bewegung höchstens so oft eine Kachel, die nicht ins Budget passt
const RING_NACH = 250;      // ms Ruhe, bevor der Ring unsichtbarer Kacheln ums Bild gezeichnet wird
// Kachelmaßstäbe rasten in Stufen von 2^(1/24) ≈ 2,9 % ein: kleine Zoom-Korrekturen und Hin-und-zurück-
// Zoomen treffen so wieder vorhandene Kacheln (in Ruhe höchstens eine Stufe gestreckt – unsichtbar)
const STUFEN_JE_VERDOPPLUNG = 24;
// Speicher für Kacheln (Pixel × 4 Byte): auf Handys knapper, damit auch ältere Geräte nicht ins Limit laufen
const SPEICHER = (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches ? 48 : 128) * 2 ** 20;

/** Kachelmaßstab zu einem Ansichtsmaßstab (eingerastet). */
const stufe = (s) => 2 ** (Math.round(Math.log2(s) * STUFEN_JE_VERDOPPLUNG) / STUFEN_JE_VERDOPPLUNG);

/** Canvas, die auf der CPU gezeichnet wird (Browser ohne willReadFrequently ignorieren die Angabe). */
function cpuCanvas(b, h) {
  const canvas = document.createElement("canvas");
  canvas.width = b;
  canvas.height = h;
  return { canvas, ctx: canvas.getContext("2d", { alpha: false, willReadFrequently: true }) };
}

export class Kacheln {
  /**
   * @param zeichnen (ctx, ansicht { s, cx, cy }, w, h) – zeichnet die Grundkarte auf eine Fläche von
   *   w × h CSS-Pixeln (ctx in Gerätepixeln, Pixeldichte wie bei setzeDichte)
   * @param hintergrund Farbe für Flächen ohne Karte
   */
  constructor(zeichnen, hintergrund) {
    this.zeichnen = zeichnen;
    this.hintergrund = hintergrund;
    this.kacheln = new Map();  // Schlüssel → { bild, s, i, j, stand, zuletzt }
    this.stand = 0;            // steigt, wenn sich das Aussehen ändert (Ebenen, Pixeldichte)
    this.bild = 0;             // laufende Bildnummer (für „zuletzt benutzt“)
    this.ks = 0;               // Maßstab der Kacheln, die gerade gebraucht werden
    this.uebersicht = null;    // { canvas, s, dpr, x0, y0, stand }
    this.dpr = 1;
    this.max = 48;
    this.noetig = 24;          // so viele Kacheln braucht ein Bild samt Ring mindestens
    this.ruhigSeit = 0;
    this.kachelZeit = 0;       // gleitender Mittelwert: ms je Kachel auf diesem Gerät
    this.zuletztGebaut = 0;
    this.statistik = { gebaut: 0, zeigen: 0, kachelZeit: 0, anzahl: 0 }; // für die Testanzeige (?debug)
  }

  setzeDichte(dpr) {
    if (dpr === this.dpr) return;
    this.dpr = dpr;
    this.veralten();
    this.grenzeSetzen();
  }

  /** Größe der Kartenfläche (CSS-Pixel): bestimmt, wie viele Kacheln im Speicher bleiben. */
  setzeGroesse(w, h) {
    this.noetig = (Math.ceil(w / KACHEL) + 3) * (Math.ceil(h / KACHEL) + 3); // sichtbare plus ein Ring
    this.grenzeSetzen();
  }

  /** Höchstzahl Kacheln: etwas Vorrat über dem Nötigen, aber höchstens so viele, wie in SPEICHER passen. */
  grenzeSetzen() {
    const g = Math.round(KACHEL * this.dpr);
    const passen = Math.floor(SPEICHER / (g * g * 4));
    this.max = Math.max(this.noetig, Math.min(Math.ceil(this.noetig * 1.3), passen));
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

    // In Ruhe scharf (Abweichung höchstens eine Stufe), in Bewegung bis ~1,7× gestreckt
    const abw = this.ks ? Math.abs(Math.log2(v.s / this.ks)) : Infinity;
    if (abw > (ruhig ? 1 / STUFEN_JE_VERDOPPLUNG : 0.75)) this.ks = stufe(v.s);
    const ks = this.ks;
    if (!ruhig) this.ruhigSeit = 0;
    else if (!this.ruhigSeit) this.ruhigSeit = start;

    // Die Übersicht gibt es immer – das erste Mal sofort, danach in Ruhe neu, wenn sie nicht mehr passt
    const u = this.uebersicht;
    const uebersichtAlt = !u || u.stand !== this.stand || u.dpr !== dpr || Math.abs(Math.log2(u.s / uebersicht.s)) > 0.5;
    if (!u) this.uebersichtBauen(uebersicht);

    // Gebrauchte Kacheln: die sichtbaren, nach kurzer Ruhe zusätzlich ein Ring drumherum (fürs nächste Verschieben)
    const T = KACHEL / ks;
    const x0 = v.cx - w / 2 / v.s, x1 = v.cx + w / 2 / v.s;
    const y0 = v.cy - h / 2 / v.s, y1 = v.cy + h / 2 / v.s;
    const ringSpaeter = ruhig && start - this.ruhigSeit < RING_NACH;
    const ring = ruhig && !ringSpaeter ? 1 : 0;
    const vi0 = Math.floor(x0 / T), vi1 = Math.floor(x1 / T), vj0 = Math.floor(y0 / T), vj1 = Math.floor(y1 / T);
    const fehlend = [];
    let sichtbarFehlt = false;
    for (let i = vi0 - ring; i <= vi1 + ring; i++) {
      for (let j = vj0 - ring; j <= vj1 + ring; j++) {
        const sichtbar = i >= vi0 && i <= vi1 && j >= vj0 && j <= vj1;
        const kachel = this.kacheln.get(this.schluessel(ks, i, j));
        if (kachel) {
          kachel.zuletzt = bild;
          continue;
        }
        fehlend.push({ i, j, sichtbar, d: Math.hypot((i + 0.5) * T - v.cx, (j + 0.5) * T - v.cy) + (sichtbar ? 0 : 1e9) });
      }
    }
    fehlend.sort((a, b) => a.d - b.d);
    let gebaut = 0;
    for (const f of fehlend) {
      const verbraucht = performance.now() - start;
      if (ruhig) {
        if (gebaut >= MAX_RUHIG || (gebaut && verbraucht + this.kachelZeit > BUDGET_RUHIG)) break;
      } else if (gebaut >= MAX_BEWEGT) {
        break;
      } else if (verbraucht + this.kachelZeit > BUDGET_BEWEGT && start - this.zuletztGebaut < ABSTAND_BEWEGT) {
        break; // passt nicht ins Budget: nur ab und zu eine, sonst ruckelt jede Geste
      }
      const t = performance.now();
      this.bauen(ks, f.i, f.j).zuletzt = bild;
      const dauer = performance.now() - t;
      this.kachelZeit = this.kachelZeit ? this.kachelZeit * 0.8 + dauer * 0.2 : dauer;
      this.zuletztGebaut = performance.now();
      this.statistik.gebaut++;
      gebaut++;
    }
    const nochOffen = fehlend.length > gebaut;
    for (const f of fehlend.slice(gebaut)) if (f.sichtbar) sichtbarFehlt = true;

    // Neue Übersicht erst, wenn alle Kacheln da sind und Zeit ist
    let uebersichtOffen = uebersichtAlt && !!u;
    if (uebersichtOffen && ruhig && !nochOffen && !gebaut) {
      this.uebersichtBauen(uebersicht);
      uebersichtOffen = false;
    }

    // Zusammensetzen
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const passend = [], andere = [];
    for (const kachel of this.kacheln.values()) {
      const t = KACHEL / kachel.s;
      if ((kachel.i + 1) * t < x0 || kachel.i * t > x1 || (kachel.j + 1) * t < y0 || kachel.j * t > y1) continue;
      if (kachel.s === ks && kachel.stand === this.stand) passend.push(kachel);
      else if (sichtbarFehlt) {
        const abweichung = Math.abs(Math.log2(kachel.s / ks));
        if (abweichung > 3) continue; // zu grob oder zu fein: dafür gibt es die Übersicht
        kachel.guete = abweichung + (kachel.stand === this.stand ? 0 : 10);
        andere.push(kachel);
      }
    }
    if (sichtbarFehlt) {
      // Lücken: Hintergrund, Übersicht und Platzhalter (die schlechtesten zuerst) darunter
      ctx.fillStyle = this.hintergrund;
      ctx.fillRect(0, 0, Math.round(w * dpr), Math.round(h * dpr));
      const o = this.uebersicht;
      ausschnitt(ctx, o.canvas, o.x0, o.y0, o.s * o.dpr, v, w, h, dpr);
      andere.sort((a, b) => b.guete - a.guete);
      for (const kachel of andere) {
        kachel.zuletzt = Math.max(kachel.zuletzt, bild - 0.5);
        const t = KACHEL / kachel.s;
        ausschnitt(ctx, kachel.bild, kachel.i * t, kachel.j * t, kachel.bild.width / t, v, w, h, dpr);
      }
    }
    // Passende Kacheln auf ganze Gerätepixel ausgerichtet, damit keine Fugen entstehen
    const f = (v.s / ks) * KACHEL * dpr;
    const ox = dpr * (w / 2 - v.cx * v.s), oy = dpr * (h / 2 - v.cy * v.s);
    for (const kachel of passend) {
      const xa = Math.round(ox + kachel.i * f), xb = Math.round(ox + (kachel.i + 1) * f);
      const ya = Math.round(oy + kachel.j * f), yb = Math.round(oy + (kachel.j + 1) * f);
      ctx.drawImage(kachel.bild, xa, ya, xb - xa, yb - ya);
    }

    this.aufraeumen();
    Object.assign(this.statistik, { zeigen: performance.now() - start, kachelZeit: this.kachelZeit, anzahl: this.kacheln.size });
    return nochOffen || uebersichtOffen || ringSpaeter;
  }

  schluessel(s, i, j) {
    return `${this.stand}|${s}|${i}|${j}`;
  }

  /** Zeichnet eine Kachel auf eine eigene CPU-Canvas; die Canvas ist die Kachel. */
  bauen(s, i, j) {
    const g = Math.round(KACHEL * this.dpr);
    const { canvas, ctx } = cpuCanvas(g, g);
    this.zeichnen(ctx, { s, cx: ((i + 0.5) * KACHEL) / s, cy: ((j + 0.5) * KACHEL) / s }, KACHEL, KACHEL);
    const kachel = { bild: canvas, s, i, j, stand: this.stand, zuletzt: this.bild };
    this.kacheln.set(this.schluessel(s, i, j), kachel);
    return kachel;
  }

  /** Die ganze Karte in kleinem Maßstab – Platzhalter, wo (noch) keine Kachel liegt. */
  uebersichtBauen({ s, rahmen }) {
    const dpr = this.dpr;
    const w = (rahmen[2] - rahmen[0]) * s, h = (rahmen[3] - rahmen[1]) * s;
    const { canvas, ctx } = cpuCanvas(Math.ceil(w * dpr), Math.ceil(h * dpr));
    this.zeichnen(ctx, { s, cx: (rahmen[0] + rahmen[2]) / 2, cy: (rahmen[1] + rahmen[3]) / 2 }, w, h);
    if (this.uebersicht) this.uebersicht.canvas.width = 0;
    this.uebersicht = { canvas, s, dpr, x0: rahmen[0], y0: rahmen[1], stand: this.stand };
  }

  /** Am längsten nicht gebrauchte Kacheln wegwerfen, bis höchstens max übrig sind. */
  aufraeumen() {
    if (this.kacheln.size <= this.max) return;
    const liste = [...this.kacheln].sort((a, b) => a[1].zuletzt - b[1].zuletzt);
    for (const [schluessel, kachel] of liste) {
      if (this.kacheln.size <= this.max || kachel.zuletzt === this.bild) break;
      this.kacheln.delete(schluessel);
      kachel.bild.width = 0; // Speicher sofort frei (sonst erst beim Aufräumen des Browsers)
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
