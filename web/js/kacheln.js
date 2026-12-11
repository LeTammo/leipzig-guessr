/*
 * Kachelspeicher für die Grundkarte (alle Ebenen ohne Tipp, Lösung und Rahmen).
 *
 * Die Grundkarte wird in Kacheln von KACHEL × KACHEL Pixeln gezeichnet. Ein Bild setzt nur fertige
 * Kacheln zusammen; fehlende werden nach und nach gezeichnet, je Bild nur so viele, wie in ein
 * kleines Zeitbudget passen (die mittleren zuerst). Bis dahin stehen Kacheln des vorigen Maßstabs
 * oder eine Übersicht der ganzen Karte als Platzhalter da. So friert beim Zoomen und Verschieben
 * nichts ein, auch wenn das Zeichnen auf dem Handy langsam ist.
 *
 * Die Kacheln liegen in einem Atlas: wenige große Canvas mit festen Plätzen, Kachel (i, j) immer auf
 * Platz (i mod nx, j mod ny). Beim Verschieben überschreibt eine neue Kachel einfach die, die aus dem
 * Bild gewandert ist. Es werden also nie Canvas angelegt oder weggeworfen, und ein Bild kopiert nur
 * Ausschnitte aus ein, zwei Bildern – beides ist auf Handys viel billiger als viele kleine Canvas.
 * Ein zweiter Atlas hält die Kacheln des vorigen Maßstabs (Platzhalter beim Zoomen).
 *
 * Maßstab der Kacheln: in Ruhe genau der aktuelle (scharf), während einer Bewegung bleibt er,
 * bis die Ansicht um mehr als ~1,7× davon abweicht – dann gibt es Kacheln im neuen Maßstab.
 * Während einer Geste wird eine Kachel nur gezeichnet, wenn sie nach bisheriger Erfahrung ins
 * Budget passt – auf langsamen Handys sonst nur gelegentlich eine, damit das Bild flüssig bleibt.
 */
export const KACHEL = 256; // CSS-Pixel je Kachelseite

const BUDGET_BEWEGT = 5;    // ms je Bild für neue Kacheln während Gesten und Animationen
const BUDGET_RUHIG = 12;    // ms je Bild in Ruhe
const ABSTAND_BEWEGT = 250; // ms: in Bewegung höchstens so oft eine Kachel, die nicht ins Budget passt
const SEITE = 8;            // Plätze je Kante einer Atlasseite: 8 × 512 = 4096 Pixel schaffen auch alte iPhones

const mod = (a, b) => ((a % b) + b) % b;

/** Feste Plätze für nx × ny Kacheln, verteilt auf Seiten von höchstens SEITE × SEITE Plätzen. */
class Atlas {
  constructor(nx, ny, g) {
    Object.assign(this, { nx, ny, g, seiten: [] });
    for (let rest = nx * ny; rest > 0; rest -= SEITE * SEITE) {
      const n = Math.min(rest, SEITE * SEITE);
      const canvas = document.createElement("canvas");
      canvas.width = Math.min(n, SEITE) * g;
      canvas.height = Math.ceil(n / SEITE) * g;
      this.seiten.push({ canvas, ctx: canvas.getContext("2d", { alpha: false }) });
    }
    this.plaetze = new Array(nx * ny).fill(null); // je Platz { s, i, j, stand } der Kachel darauf
  }

  platz(i, j) {
    return mod(j, this.ny) * this.nx + mod(i, this.nx);
  }

  /** Seite und Lage (Bildpixel) eines Platzes. */
  ort(p) {
    const q = p % (SEITE * SEITE);
    return { seite: this.seiten[Math.floor(p / (SEITE * SEITE))], x: (q % SEITE) * this.g, y: Math.floor(q / SEITE) * this.g };
  }

  kachel(s, i, j, stand) {
    const k = this.plaetze[this.platz(i, j)];
    return k && k.s === s && k.i === i && k.j === j && k.stand === stand ? k : null;
  }

  leer() {
    return !this.plaetze.some(Boolean);
  }

  freigeben() {
    for (const s of this.seiten) s.canvas.width = s.canvas.height = 0; // Speicher (v. a. in Safari) sofort frei
  }
}

export class Kacheln {
  /**
   * @param zeichnen (ctx, ansicht { s, cx, cy }, w, h, ox, oy) – zeichnet die Grundkarte auf eine Fläche
   *   von w × h CSS-Pixeln, deren linke obere Ecke bei (ox, oy) Gerätepixeln liegt (Pixeldichte wie bei
   *   setzeDichte). Was außerhalb liegt, schneidet der Aufrufer ab.
   * @param hintergrund Farbe für Flächen ohne Karte
   */
  constructor(zeichnen, hintergrund) {
    this.zeichnen = zeichnen;
    this.hintergrund = hintergrund;
    this.atlas = null;       // Kacheln im Maßstab ks
    this.alt = null;         // Kacheln des vorigen Maßstabs (Platzhalter)
    this.stand = 0;          // steigt, wenn sich das Aussehen ändert (Ebenen)
    this.ks = 0;             // Maßstab der Kacheln, die gerade gebraucht werden
    this.uebersicht = null;  // { canvas, s, dpr, x0, y0, stand }
    this.dpr = 1;
    this.nx = 4;
    this.ny = 6;
    this.kachelZeit = 0;     // gleitender Mittelwert: ms je Kachel auf diesem Gerät
    this.zuletztGebaut = 0;
    this.statistik = { gebaut: 0, zeigen: 0, kachelZeit: 0, anzahl: 0 }; // für die Testanzeige (?debug)
  }

  setzeDichte(dpr) {
    if (dpr === this.dpr) return;
    this.dpr = dpr;
    this.verwerfen();
  }

  /** Größe der Kartenfläche (CSS-Pixel): Der Atlas fasst die sichtbaren Kacheln und einen Rand. */
  setzeGroesse(w, h) {
    const nx = Math.ceil(w / KACHEL) + 2, ny = Math.ceil(h / KACHEL) + 2;
    // Nur wachsen – sonst würde z. B. jede Drehung des Handys alles neu zeichnen lassen
    if (nx <= this.nx && ny <= this.ny && this.atlas) return;
    this.nx = Math.max(nx, this.atlas ? this.nx : 0);
    this.ny = Math.max(ny, this.atlas ? this.ny : 0);
    this.verwerfen();
  }

  verwerfen() {
    this.atlas?.freigeben();
    this.alt?.freigeben();
    this.atlas = this.alt = null;
  }

  /** Aussehen geändert: alte Kacheln bleiben als Platzhalter, bis neue fertig sind. */
  veralten() {
    this.stand++;
  }

  neuerAtlas() {
    return new Atlas(this.nx, this.ny, Math.round(KACHEL * this.dpr));
  }

  /**
   * Setzt das Bild für die Ansicht v (w × h CSS-Pixel) auf ctx zusammen und zeichnet dabei fehlende
   * Kacheln im Rahmen des Zeitbudgets. → true, wenn noch Kacheln fehlen (dann bald wieder aufrufen).
   * uebersicht: { s, rahmen } – Maßstab und Kartenrahmen der Übersicht (Platzhalter für alles).
   */
  zeigen(ctx, v, w, h, { ruhig, uebersicht }) {
    const dpr = this.dpr;
    const start = performance.now();
    this.atlas ??= this.neuerAtlas();

    // Maßstab der Kacheln: in Ruhe exakt, in Bewegung mit Spielraum. Wechselt er, wird der bisherige
    // Atlas zum Platzhalter-Atlas (wenn er etwas enthält) und der andere wird frei.
    const k = this.ks ? v.s / this.ks : 0;
    if (ruhig || !(k > 0.6 && k < 1.7)) {
      if (v.s !== this.ks) {
        if (!this.atlas.leer()) [this.atlas, this.alt] = [this.alt || this.neuerAtlas(), this.atlas];
        this.atlas.plaetze.fill(null);
      }
      this.ks = v.s;
    }
    const ks = this.ks, atlas = this.atlas;

    // Die Übersicht gibt es immer – das erste Mal sofort, danach in Ruhe neu, wenn sie nicht mehr passt
    const u = this.uebersicht;
    const uebersichtAlt = !u || u.stand !== this.stand || u.dpr !== dpr || Math.abs(Math.log2(u.s / uebersicht.s)) > 0.5;
    if (!u) this.uebersichtBauen(uebersicht);

    // Sichtbare Kacheln und das Fenster aus nx × ny Kacheln drumherum, das in den Atlas passt
    const T = KACHEL / ks; // Kachelbreite in Metern
    const x0 = v.cx - w / 2 / v.s, x1 = v.cx + w / 2 / v.s;
    const y0 = v.cy - h / 2 / v.s, y1 = v.cy + h / 2 / v.s;
    const vi0 = Math.floor(x0 / T), vi1 = Math.floor(x1 / T), vj0 = Math.floor(y0 / T), vj1 = Math.floor(y1 / T);
    const wi0 = Math.floor((vi0 + vi1 + 1 - atlas.nx) / 2), wj0 = Math.floor((vj0 + vj1 + 1 - atlas.ny) / 2);
    const fehlend = [];
    let sichtbarFehlt = false;
    for (let i = wi0; i < wi0 + atlas.nx; i++) {
      for (let j = wj0; j < wj0 + atlas.ny; j++) {
        if (atlas.kachel(ks, i, j, this.stand)) continue;
        const sichtbar = i >= vi0 && i <= vi1 && j >= vj0 && j <= vj1;
        if (!sichtbar && !ruhig) continue; // den Rand nur in Ruhe vorbereiten
        fehlend.push({ i, j, d: Math.hypot((i + 0.5) * T - v.cx, (j + 0.5) * T - v.cy) + (sichtbar ? 0 : 1e9) });
      }
    }
    // Sichtbare Kacheln außerhalb des Fensters (nur stark herausgezoomt während einer Geste)
    if (vi1 - vi0 + 1 > atlas.nx || vj1 - vj0 + 1 > atlas.ny) sichtbarFehlt = true;

    fehlend.sort((a, b) => a.d - b.d);
    let gebaut = 0;
    for (const f of fehlend) {
      const verbraucht = performance.now() - start;
      if (ruhig) {
        if (gebaut && verbraucht > BUDGET_RUHIG) break;
      } else if (verbraucht + this.kachelZeit > BUDGET_BEWEGT) {
        // passt nicht ins Budget: nur ab und zu eine, sonst ruckelt jede Geste
        if (gebaut || start - this.zuletztGebaut < ABSTAND_BEWEGT) break;
      }
      const t = performance.now();
      this.bauen(atlas, ks, f.i, f.j);
      const dauer = performance.now() - t;
      this.kachelZeit = this.kachelZeit ? this.kachelZeit * 0.8 + dauer * 0.2 : dauer;
      this.zuletztGebaut = performance.now();
      this.statistik.gebaut++;
      gebaut++;
    }
    const nochOffen = fehlend.length > gebaut;
    for (const f of fehlend.slice(gebaut)) if (f.d < 1e9) sichtbarFehlt = true;

    // Neue Übersicht erst, wenn alle Kacheln da sind und Zeit ist
    let uebersichtOffen = uebersichtAlt && !!u;
    if (uebersichtOffen && ruhig && !nochOffen && performance.now() - start < BUDGET_RUHIG) {
      this.uebersichtBauen(uebersicht);
      uebersichtOffen = false;
    }

    // Zusammensetzen
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (sichtbarFehlt) {
      // Lücken: Hintergrund, Übersicht, Kacheln des vorigen Maßstabs und veraltete Kacheln darunter
      ctx.fillStyle = this.hintergrund;
      ctx.fillRect(0, 0, Math.round(w * dpr), Math.round(h * dpr));
      const o = this.uebersicht;
      ausschnitt(ctx, o.canvas, 0, 0, o.canvas.width, o.canvas.height, o.x0, o.y0, o.s * o.dpr, v, w, h, dpr);
      for (const a of [this.alt, atlas]) {
        if (!a) continue;
        a.plaetze.forEach((kachel, p) => {
          if (!kachel || (a === atlas && kachel.stand === this.stand)) return;
          if (Math.abs(Math.log2(kachel.s / ks)) > 3) return; // zu grob oder zu fein: dafür gibt es die Übersicht
          const t = KACHEL / kachel.s, { seite, x, y } = a.ort(p);
          ausschnitt(ctx, seite.canvas, x, y, a.g, a.g, kachel.i * t, kachel.j * t, a.g / t, v, w, h, dpr);
        });
      }
    }
    // Passende Kacheln, auf ganze Gerätepixel ausgerichtet, damit keine Fugen entstehen
    const f = (v.s / ks) * KACHEL * dpr;
    const ox = dpr * (w / 2 - v.cx * v.s), oy = dpr * (h / 2 - v.cy * v.s);
    for (let i = Math.max(vi0, wi0); i <= Math.min(vi1, wi0 + atlas.nx - 1); i++) {
      for (let j = Math.max(vj0, wj0); j <= Math.min(vj1, wj0 + atlas.ny - 1); j++) {
        if (!atlas.kachel(ks, i, j, this.stand)) continue;
        const { seite, x, y } = atlas.ort(atlas.platz(i, j));
        const xa = Math.round(ox + i * f), xb = Math.round(ox + (i + 1) * f);
        const ya = Math.round(oy + j * f), yb = Math.round(oy + (j + 1) * f);
        ctx.drawImage(seite.canvas, x, y, atlas.g, atlas.g, xa, ya, xb - xa, yb - ya);
      }
    }

    Object.assign(this.statistik, {
      zeigen: performance.now() - start,
      kachelZeit: this.kachelZeit,
      anzahl: atlas.plaetze.filter(Boolean).length,
    });
    return nochOffen || uebersichtOffen;
  }

  /** Kachel (i, j) im Maßstab s auf ihren Platz im Atlas zeichnen. */
  bauen(atlas, s, i, j) {
    const p = atlas.platz(i, j);
    const { seite, x, y } = atlas.ort(p);
    const ctx = seite.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    ctx.rect(x, y, atlas.g, atlas.g);
    ctx.clip();
    this.zeichnen(ctx, { s, cx: ((i + 0.5) * KACHEL) / s, cy: ((j + 0.5) * KACHEL) / s }, KACHEL, KACHEL, x, y);
    ctx.restore();
    atlas.plaetze[p] = { s, i, j, stand: this.stand };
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
    this.zeichnen(ctx, { s, cx: (rahmen[0] + rahmen[2]) / 2, cy: (rahmen[1] + rahmen[3]) / 2 }, w, h, 0, 0);
    this.uebersicht = { canvas: c, s, dpr, x0: rahmen[0], y0: rahmen[1], stand: this.stand };
  }
}

/**
 * Zeichnet den sichtbaren Teil eines Bildausschnitts (qx, qy, qb, qh in Bildpixeln), dessen linke obere
 * Ecke bei (mx0, my0) Kartenmetern liegt, mit ms Bildpixeln je Meter. Nur der sichtbare Teil wird
 * übertragen – wichtig bei starker Vergrößerung, sonst wären die Zielrechtecke riesig.
 */
function ausschnitt(ctx, bild, qx, qy, qb, qh, mx0, my0, ms, v, w, h, dpr) {
  const ax = Math.max(v.cx - w / 2 / v.s, mx0), bx = Math.min(v.cx + w / 2 / v.s, mx0 + qb / ms);
  const ay = Math.max(v.cy - h / 2 / v.s, my0), by = Math.min(v.cy + h / 2 / v.s, my0 + qh / ms);
  if (!(ax < bx && ay < by)) return;
  ctx.drawImage(bild,
    qx + (ax - mx0) * ms, qy + (ay - my0) * ms, (bx - ax) * ms, (by - ay) * ms,
    dpr * ((ax - v.cx) * v.s + w / 2), dpr * ((ay - v.cy) * v.s + h / 2), dpr * (bx - ax) * v.s, dpr * (by - ay) * v.s);
}
