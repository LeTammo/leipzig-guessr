/*
 * Die Karte: zeichnet alle Ebenen auf ein <canvas>, zoomt und verschiebt und
 * meldet Klicks in Kartenmetern zurück.
 */
import { Treffersuche } from "./hover.js";

export const FARBEN = {
  hintergrund: "#e7eaee",   // außerhalb der Stadt
  stadt: "#fdfdfc",
  stadtgrenze: "#1d3f8c",
  rahmen: "#1d3f8c",
  rahmenText: "#1d3f8c",
  gitter: "rgba(29, 63, 140, 0.09)",
  ortsteilgrenze: "#4a78bd",
  ortsteilHover: "#3b6aa8",
  orte: "#8250df",
  orteHover: "#4c1d95",
  strasseHover: "#3d3b36",
  parkHover: "#3f7a2c",
  wasserHover: "#1f6391",
  wasser: "#b7d3e3",
  wasserLinie: "#9cc3d8",
  park: "#d7e8cc",
  wald: "#c6dbb8",
  kleingarten: "#e3ead6",
  friedhof: "#d9e2d0",
  bahn: "#b3b0aa",
  autobahn: "#a9a6a0",
  strasseGross: "#a9a6a0",
  strasseMittel: "#bdbab4",
  strasseKlein: "#d0cdc7",
  tram: "#e2761b",
  bus: "#f0aa62",
  sbahn: "#b4520f",
  haltestelle: "#b4520f",   // auch Bahnhöfe
  linieHover: "#6e2a04",
  loesung: "#d6336c",
  richtig: "#2b8a3e",
  teil: "#b86e00",
  falsch: "#c92a2a",
};

export const RAHMEN = 24;            // Pixel, muss zu --rahmen in style.css passen
export const PLANQUADRAT_M = 1000;
const SCHRIFT = '"Barlow", "Helvetica Neue", Arial, sans-serif';
const SCHMAL = '"Barlow Condensed", "Arial Narrow", sans-serif';

const ZOOM_MIN_FAKTOR = 0.8;   // wie weit man über die Gesamtansicht hinaus herauszoomen darf
const ZOOM_MAX = 6;            // Pixel pro Meter

/** Path2D aus flachen Ringen/Linienzügen. */
function pfad(listen, schliessen, ziel = new Path2D()) {
  for (const a of listen) {
    if (a.length < 4) continue;
    ziel.moveTo(a[0], a[1]);
    for (let i = 2; i < a.length; i += 2) ziel.lineTo(a[i], a[i + 1]);
    if (schliessen) ziel.closePath();
  }
  return ziel;
}

/** Strichstärken wachsen mit dem Zoom leicht mit. */
function strichFaktor(s) {
  return Math.max(0.55, Math.min(3, Math.sqrt(s / 0.12)));
}

/** Douglas-Peucker für flache Koordinatenlisten [x0, y0, x1, y1, …]; Anfangs- und Endpunkt bleiben. */
function vereinfachen(a, toleranz) {
  const n = a.length / 2;
  if (toleranz <= 0 || n <= 2) return a;
  const behalten = new Uint8Array(n);
  behalten[0] = behalten[n - 1] = 1;
  const t2 = toleranz * toleranz;
  const stapel = [0, n - 1];
  while (stapel.length) {
    const ende = stapel.pop(), anfang = stapel.pop();
    const ax = a[2 * anfang], ay = a[2 * anfang + 1];
    const dx = a[2 * ende] - ax, dy = a[2 * ende + 1] - ay, l2 = dx * dx + dy * dy;
    let max = 0, index = -1;
    for (let i = anfang + 1; i < ende; i++) {
      let px = a[2 * i] - ax, py = a[2 * i + 1] - ay;
      if (l2 > 0) {
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / l2));
        px -= t * dx;
        py -= t * dy;
      }
      const d2 = px * px + py * py;
      if (d2 > max) { max = d2; index = i; }
    }
    if (max > t2) {
      behalten[index] = 1;
      stapel.push(anfang, index, index, ende);
    }
  }
  const raus = [];
  for (let i = 0; i < n; i++) if (behalten[i]) raus.push(a[2 * i], a[2 * i + 1]);
  return raus;
}

/*
 * Detailstufen: Nah wird die volle Geometrie in 1-km-Kacheln gezeichnet (nur was im Bild ist),
 * weiter weg vereinfacht in größeren Kacheln, ganz weit weg stark vereinfacht in einem Stück.
 * toleranz in Metern liegt jeweils unter einem halben Pixel der Stufe.
 */
const DETAILSTUFEN = [
  { abMassstab: 0.2, toleranz: 0, kachel: 1000 },
  { abMassstab: 0.05, toleranz: 2, kachel: 4000 },
  { abMassstab: 0, toleranz: 8, kachel: Infinity },
];

/** Eine Kartenebene aus vielen Linienzügen/Flächen, zerlegt nach Detailstufe und Kachel. */
class Ebene {
  constructor() {
    this.teile = [];
    this.stufen = [];
  }

  hinzu(geom, geschlossen) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const a of geom) {
      for (let i = 0; i < a.length; i += 2) {
        if (a[i] < x0) x0 = a[i];
        if (a[i] > x1) x1 = a[i];
        if (a[i + 1] < y0) y0 = a[i + 1];
        if (a[i + 1] > y1) y1 = a[i + 1];
      }
    }
    if (x0 <= x1) this.teile.push({ geom, geschlossen, x0, y0, x1, y1 });
  }

  /** Kacheln einer Detailstufe, beim ersten Gebrauch gebaut. Jedes Teil liegt in genau einer Kachel. */
  kacheln(i) {
    if (this.stufen[i]) return this.stufen[i];
    const { toleranz, kachel } = DETAILSTUFEN[i];
    const karte = new Map();
    for (const t of this.teile) {
      const schluessel = kachel === Infinity ? 0
        : `${Math.floor((t.x0 + t.x1) / 2 / kachel)},${Math.floor((t.y0 + t.y1) / 2 / kachel)}`;
      let k = karte.get(schluessel);
      if (!k) karte.set(schluessel, (k = { pfad: new Path2D(), x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }));
      const geom = toleranz ? t.geom.map((a) => vereinfachen(a, toleranz)) : t.geom;
      pfad(geom, t.geschlossen, k.pfad);
      k.x0 = Math.min(k.x0, t.x0); k.y0 = Math.min(k.y0, t.y0);
      k.x1 = Math.max(k.x1, t.x1); k.y1 = Math.max(k.y1, t.y1);
    }
    return (this.stufen[i] = [...karte.values()]);
  }

  /** Pfade, die den sichtbaren Ausschnitt { x0, y0, x1, y1, s } berühren. */
  pfade(sicht) {
    const i = DETAILSTUFEN.findIndex((d) => sicht.s >= d.abMassstab);
    return this.kacheln(i)
      .filter((k) => k.x1 >= sicht.x0 && k.x0 <= sicht.x1 && k.y1 >= sicht.y0 && k.y0 <= sicht.y1)
      .map((k) => k.pfad);
  }
}

/** Gestrichelte Linie vom Tipp zur Lösung (Bildschirmkoordinaten), mit weißer Kontur und Endpunkt. */
function abstandsLinie(ctx, ax, ay, bx, by, breite = 3) {
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.setLineDash([]);
  ctx.strokeStyle = "rgba(255,255,255,0.95)";
  ctx.lineWidth = breite + 4;
  ctx.stroke();
  ctx.setLineDash([breite * 2.5, breite * 2]);
  ctx.strokeStyle = FARBEN.rahmen;
  ctx.lineWidth = breite;
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(bx, by, breite + 1.5, 0, Math.PI * 2);
  ctx.fillStyle = FARBEN.rahmen;
  ctx.fill();
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2;
  ctx.stroke();
}

/** Pin (umgedrehter Tropfen) mit der Spitze auf (x, y), in Bildschirmkoordinaten. */
function pinZeichnen(ctx, x, y, farbe, nummer) {
  const r = 11, h = r * 2.6;
  const cy = y - h, w = Math.acos(r / h);
  ctx.save();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.arc(x, cy, r, Math.PI / 2 + w, Math.PI / 2 - w + Math.PI * 2);
  ctx.closePath();
  ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1.5;
  ctx.fillStyle = farbe;
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = "#fff";
  if (nummer) {
    ctx.font = `700 12px ${SCHMAL}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(nummer), x, cy + 1);
  } else {
    ctx.beginPath();
    ctx.arc(x, cy, 4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

export class Karte {
  constructor(canvas, daten) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.daten = daten;
    this.markierung = null;
    this.tipp = null;
    this.andere = [];       // Antworten der Mitspieler (siehe setzeAndere)
    this.beiKlick = null;   // (x, y) in Kartenmetern
    this.rahmenBreite = RAHMEN; // 0 = ohne Kartenrahmen (Handy ohne Planquadrate)
    this.optionen = {};     // sichtbare Ebenen, Schlüssel wie STANDARD in config.js
    this.hoverModus = null; // { typ, kategorie } der Frage, { typ: "alles" } oder null
    this.hover = null;      // { art: "flaeche" | "linie" | "punkte", el, farbe }
    this.schild = document.createElement("div");
    this.schild.className = "karten-schild";
    this.schild.hidden = true;
    document.body.append(this.schild);
    this.ebenenBauen();
    this.ereignisse();
    this.groesseAnpassen();
    this.gesamtansicht(false);
    document.fonts?.ready.then(() => this.zeichnen());
  }

  // ------------------------------------------------------------------ Ebenen
  ebenenBauen() {
    const e = (this.ebenen = {});
    const flaechen = ["stadt", "wasser", "flussflaeche", "park", "wald", "kleingarten", "friedhof"];
    for (const a of flaechen) e[a] = new Ebene();
    for (const a of ["fluss", "bach", "bahn", "autobahn", "piste", "stadtgrenze"]) e[a] = new Ebene();
    for (const h of this.daten.hintergrund) e[h.art]?.hinzu(h.geom, h.typ === "flaeche");
    e.ortsteile = new Ebene();
    for (const o of this.daten.ortsteile) e.ortsteile.hinzu(o.geom, true);

    // Straßen nach Bedeutung (klasse: 0 Autobahn … 7 Zufahrt)
    for (const a of ["strGross", "strMittel", "strKlein", "strZufahrt"]) e[a] = new Ebene();
    for (const s of this.daten.strassen) {
      const ziel = s.klasse <= 3 ? e.strGross : s.klasse === 4 ? e.strMittel : s.klasse <= 6 ? e.strKlein : e.strZufahrt;
      ziel.hinzu(s.geom, false);
    }
    for (const a of ["tram", "bus", "sbahn"]) e[a] = new Ebene();
    for (const l of this.daten.linien) e[l.art].hinzu(l.geom, false);

    // Eigene Formen für Orte, die der Hintergrund nicht schon zeichnet
    this.treffer = new Treffersuche(this.daten, FARBEN);
    const formen = (liste, name) => {
      e[name + "Flaeche"] = new Ebene();
      e[name + "Linie"] = new Ebene();
      const punkte = [];
      for (const o of liste) {
        if (o.geomtyp === "flaeche") e[name + "Flaeche"].hinzu(o.geom, true);
        else if (o.geomtyp === "linie") e[name + "Linie"].hinzu(o.geom, false);
        else punkte.push([o.x, o.y]);
      }
      return punkte;
    };
    this.ortePunkte = formen(this.treffer.sehenswertes, "orte");
    this.bahnhofPunkte = formen(this.treffer.bahnhofOrte, "bahnhof");
    this.naturPunkte = formen(this.treffer.naturOrte, "natur");
    this.haltePunkte = this.daten.haltestellen.filter((h) => !h.sbahn).flatMap((h) => h.punkte);
    this.bahnhofQuadratPunkte = [
      ...this.daten.haltestellen.filter((h) => h.sbahn).flatMap((h) => h.punkte),
      ...this.bahnhofPunkte,
    ];
    this.punktPfade = new Map(); // fertige Kreis-/Quadratpfade je Punktliste und Radius

    // Alle Detailstufen im Leerlauf vorbereiten, damit das erste Zoomen nicht hakt
    const leerlauf = window.requestIdleCallback || ((f) => setTimeout(f, 200));
    const offen = Object.values(e).filter((x) => x instanceof Ebene)
      .flatMap((x) => DETAILSTUFEN.map((_, i) => () => x.kacheln(i)));
    const weiter = () => offen.length && leerlauf(() => {
      offen.shift()();
      weiter();
    });
    weiter();
  }

  // ------------------------------------------------------------- Ansicht
  groesseAnpassen() {
    const r = this.canvas.getBoundingClientRect();
    // Mehr als doppelte Pixeldichte sieht man auf der Karte kaum, kostet aber mehr als doppelt so viel Zeichenzeit
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = r.width;
    this.h = r.height;
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
    this.grund = null;
    this.zeichnen();
  }

  /**
   * Freie Fläche für die Karte festlegen (Pixel, die von Rahmen, Titelblatt,
   * Frage oder Rückmeldung verdeckt sind). Wird beim nächsten Zoomen berücksichtigt.
   */
  setzeRand(rand) {
    const B = this.rahmenBreite;
    this.rand = { links: B, oben: B, rechts: 0, unten: 0, ...rand };
  }

  /** Ansicht, die den Rahmen [x0, y0, x1, y1] mit `abstand` Pixeln Luft in der freien Fläche zeigt. */
  ansichtFuer(r, abstand = 50, extraUnten = 0) {
    const B = this.rahmenBreite;
    const { links, oben, rechts, unten } = this.rand || { links: B, oben: B, rechts: 0, unten: 0 };
    const u = unten + extraUnten;
    const w = Math.max(r[2] - r[0], 1), h = Math.max(r[3] - r[1], 1);
    const s = Math.min(ZOOM_MAX,
      (this.w - links - rechts - 2 * abstand) / w,
      (this.h - oben - u - 2 * abstand) / h);
    const mitteX = (links + this.w - rechts) / 2, mitteY = (oben + this.h - u) / 2;
    return {
      cx: (r[0] + r[2]) / 2 - (mitteX - this.w / 2) / s,
      cy: (r[1] + r[3]) / 2 - (mitteY - this.h / 2) / s,
      s,
    };
  }

  gesamtansicht(animiert = true) {
    const r = this.daten.meta.stadtRahmen || this.daten.meta.rahmen;
    this.gesamt = this.ansichtFuer(r, 20);
    this.fliegeZu(this.gesamt, animiert);
  }

  zeigeRahmen(r, animiert = true, minGroesse = 800, extraUnten = 120) {
    // Zu kleine Rahmen (ein einzelner Punkt) auf eine Mindestgröße aufweiten
    const cx = (r[0] + r[2]) / 2, cy = (r[1] + r[3]) / 2;
    const hw = Math.max((r[2] - r[0]) / 2, minGroesse / 2), hh = Math.max((r[3] - r[1]) / 2, minGroesse / 2);
    this.fliegeZu(this.ansichtFuer([cx - hw, cy - hh, cx + hw, cy + hh], 80, extraUnten), animiert);
  }

  begrenzen(v) {
    // Herauszoomen bis etwas über die Gesamtansicht hinaus – aber mindestens so weit,
    // dass der ganze Kartenausschnitt (inkl. Umland) passt, damit Klick und Lösung
    // auch bei weit entfernten Punkten gemeinsam ins Bild passen.
    const ganz = this.ansichtFuer(this.daten.meta.rahmen, 0).s;
    const minS = Math.min((this.gesamt?.s || 0.01) * ZOOM_MIN_FAKTOR, ganz);
    const s = Math.max(minS, Math.min(ZOOM_MAX, v.s));
    const r = this.daten.meta.rahmen;
    return { s, cx: Math.max(r[0], Math.min(r[2], v.cx)), cy: Math.max(r[1], Math.min(r[3], v.cy)) };
  }

  fliegeZu(ziel, animiert = true) {
    ziel = this.begrenzen(ziel);
    cancelAnimationFrame(this.animation);
    if (!animiert || !this.ansicht) {
      this.ansicht = ziel;
      this.zeichnen();
      return;
    }
    const start = { ...this.ansicht };
    const t0 = performance.now();
    const dauer = 650;
    const schritt = (t) => {
      let k = Math.min(1, (t - t0) / dauer);
      k = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; // easeInOutCubic
      const ls = Math.log(start.s) + (Math.log(ziel.s) - Math.log(start.s)) * k;
      this.ansicht = {
        s: Math.exp(ls),
        cx: start.cx + (ziel.cx - start.cx) * k,
        cy: start.cy + (ziel.cy - start.cy) * k,
      };
      this.zeichnen();
      if (k < 1) this.animation = requestAnimationFrame(schritt);
    };
    this.animation = requestAnimationFrame(schritt);
  }

  zoomUm(faktor, sx = this.w / 2, sy = this.h / 2, animiert = false) {
    const v = this.ansicht;
    const [mx, my] = this.zuKarte(sx, sy);
    const s = v.s * faktor;
    const ziel = { s, cx: mx - (sx - this.w / 2) / s, cy: my - (sy - this.h / 2) / s };
    if (animiert) this.fliegeZu(ziel);
    else {
      this.ansicht = this.begrenzen(ziel);
      this.zeichnen();
    }
  }

  /** Nach dem Wischen langsam ausgleiten lassen (Geschwindigkeit aus den letzten Bewegungen). */
  ausgleiten(verlauf) {
    if (verlauf.length < 2) return;
    const a = verlauf[0], b = verlauf.at(-1);
    const dt = b.t - a.t;
    if (dt <= 0 || performance.now() - b.t > 80) return;
    let vx = (b.x - a.x) / dt, vy = (b.y - a.y) / dt; // Pixel pro Millisekunde
    if (Math.hypot(vx, vy) < 0.25) return;
    let zuletzt = performance.now();
    const schritt = (t) => {
      const d = t - zuletzt;
      zuletzt = t;
      const v = this.ansicht;
      this.ansicht = this.begrenzen({ s: v.s, cx: v.cx - (vx * d) / v.s, cy: v.cy - (vy * d) / v.s });
      this.zeichnen();
      const bremse = Math.pow(0.94, d / 16);
      vx *= bremse;
      vy *= bremse;
      if (Math.hypot(vx, vy) > 0.02) this.animation = requestAnimationFrame(schritt);
    };
    this.animation = requestAnimationFrame(schritt);
  }

  zuKarte(sx, sy) {
    const v = this.ansicht;
    return [v.cx + (sx - this.w / 2) / v.s, v.cy + (sy - this.h / 2) / v.s];
  }

  zuBild(x, y) {
    const v = this.ansicht;
    return [(x - v.cx) * v.s + this.w / 2, (y - v.cy) * v.s + this.h / 2];
  }

  /** Aktuelle Ansicht { cx, cy, s } – zum Merken über ein Neuladen hinweg. */
  get ansichtJetzt() {
    return this.ansicht && { ...this.ansicht };
  }

  get massstab() {
    return this.ansicht.s;
  }

  // ------------------------------------------------------------- Eingaben
  ereignisse() {
    const c = this.canvas;
    let ziehen = null;

    c.addEventListener("wheel", (ev) => {
      ev.preventDefault();
      cancelAnimationFrame(this.animation);
      const r = c.getBoundingClientRect();
      // Trackpads liefern viele kleine Schritte, Mausräder wenige große
      const delta = ev.deltaMode === 1 ? ev.deltaY * 30 : ev.deltaY;
      this.zoomUm(Math.exp(-delta * 0.0022), ev.clientX - r.left, ev.clientY - r.top);
    }, { passive: false });

    // Zeiger: Maus oder Finger. Ein Finger verschiebt, zwei Finger zoomen und verschieben,
    // Tippen ohne Bewegung setzt den Tipp. Nach dem Wischen gleitet die Karte aus.
    const zeiger = new Map();
    let geste = null;
    const mitte = () => {
      const p = [...zeiger.values()];
      const x = p.reduce((a, q) => a + q.x, 0) / p.length, y = p.reduce((a, q) => a + q.y, 0) / p.length;
      const abstand = p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0;
      return { x, y, abstand };
    };
    // Neuer Bezugspunkt, sobald Finger dazukommen oder wegfallen
    const bezug = (bisher) => {
      const m = mitte();
      return {
        m, ansicht: { ...this.ansicht },
        bewegt: bisher?.bewegt || false,
        mehrfinger: bisher?.mehrfinger || zeiger.size > 1,
        touch: bisher?.touch ?? true,
        verlauf: [],
      };
    };
    const position = (ev) => {
      const r = c.getBoundingClientRect();
      return { x: ev.clientX - r.left, y: ev.clientY - r.top };
    };

    c.addEventListener("pointerdown", (ev) => {
      if (ev.pointerType === "mouse" && ev.button !== 0) return;
      cancelAnimationFrame(this.animation);
      try {
        c.setPointerCapture(ev.pointerId);
      } catch {}
      zeiger.set(ev.pointerId, position(ev));
      geste = bezug(geste);
      if (zeiger.size === 1) geste.touch = ev.pointerType !== "mouse";
    });
    let hoverGeplant = false;
    c.addEventListener("pointermove", (ev) => {
      if (!zeiger.has(ev.pointerId)) {
        // Hover höchstens einmal pro Bild prüfen
        if (ev.pointerType === "mouse" && !hoverGeplant) {
          hoverGeplant = true;
          const { x: sx, y: sy } = position(ev);
          const cx = ev.clientX, cy = ev.clientY;
          requestAnimationFrame(() => {
            hoverGeplant = false;
            this.hoverPruefen(sx, sy);
            this.schildZeigen(cx, cy);
          });
        }
        return;
      }
      zeiger.set(ev.pointerId, position(ev));
      this.schild.hidden = true;
      const m = mitte();
      const schwelle = geste.touch ? 10 : 5;
      if (!geste.bewegt && zeiger.size === 1 && Math.hypot(m.x - geste.m.x, m.y - geste.m.y) < schwelle) return;
      geste.bewegt = true;
      c.classList.add("zieht");
      const a = geste.ansicht;
      const s = zeiger.size > 1 && geste.m.abstand ? a.s * (m.abstand / geste.m.abstand) : a.s;
      // Der Kartenpunkt unter der Startmitte bleibt unter den Fingern
      const mx = a.cx + (geste.m.x - this.w / 2) / a.s, my = a.cy + (geste.m.y - this.h / 2) / a.s;
      this.ansicht = this.begrenzen({ s, cx: mx - (m.x - this.w / 2) / s, cy: my - (m.y - this.h / 2) / s });
      const jetzt = performance.now();
      geste.verlauf.push({ t: jetzt, x: m.x, y: m.y });
      while (geste.verlauf.length > 2 && jetzt - geste.verlauf[0].t > 100) geste.verlauf.shift();
      this.zeichnen();
    });
    const ende = (ev) => {
      if (!zeiger.has(ev.pointerId)) return;
      const pos = position(ev);
      zeiger.delete(ev.pointerId);
      if (zeiger.size) {
        geste = bezug({ ...geste, mehrfinger: true });
        return;
      }
      const war = geste;
      geste = null;
      c.classList.remove("zieht");
      if (!war.bewegt && !war.mehrfinger) {
        // Klicks auf den Kartenrahmen zählen nicht als Antwort
        if (ev.type === "pointerup" && this.beiKlick && pos.x > this.rahmenBreite && pos.y > this.rahmenBreite) this.beiKlick(...this.zuKarte(pos.x, pos.y));
      } else if (war.touch && !war.mehrfinger) {
        this.ausgleiten(war.verlauf);
      }
    };
    c.addEventListener("pointerup", ende);
    c.addEventListener("pointerleave", () => {
      this.schild.hidden = true;
      if (this.hover) {
        this.hover = null;
        this.zeichnen();
      }
    });
    c.addEventListener("pointercancel", ende);

    window.addEventListener("resize", () => this.groesseAnpassen());
    window.addEventListener("keydown", (ev) => {
      if (ev.target.closest?.("input, textarea")) return;
      if (ev.key === "+" || ev.key === "=") this.zoomUm(1.6, undefined, undefined, true);
      else if (ev.key === "-") this.zoomUm(1 / 1.6, undefined, undefined, true);
      else if (ev.key === "0") this.gesamtansicht();
    });
  }

  /** Kartenrahmen mit Planquadraten und Maßstab zeigen oder ausblenden (auch für das Layout per --rahmen). */
  setzeRahmen(sichtbar) {
    this.rahmenBreite = sichtbar ? RAHMEN : 0;
    document.documentElement.style.setProperty("--rahmen", `${this.rahmenBreite}px`);
    this.zeichnen();
  }

  /** Sichtbare Ebenen ändern, z. B. { ortsteilgrenzen: false }. */
  setzeOptionen(o) {
    Object.assign(this.optionen, o);
    this.hover = null;
    this.grund = null;
    this.zeichnen();
  }

  // ------------------------------------------------------------- Markierungen
  /**
   * Alle Ergebnisse einer Runde: [{ nr, typ, element, klick, naechster, richtig, teil }].
   * Sichtbar, solange keine einzelne Markierung gesetzt ist.
   */
  setzeUebersicht(liste) {
    this.uebersicht = liste;
    this.zeichnen();
  }

  /**
   * Antworten der Mitspieler: [{ x, y, nx, ny, richtig, entfernung, farbe, kuerzel, name }]. Gezeichnet zur
   * Markierung (mit Namen und Entfernung) bzw. zur Übersicht (ohne), jeweils unter den eigenen Pins.
   */
  setzeAndere(liste) {
    this.andere = liste || [];
    this.zeichnen();
  }

  /** Tipp { x, y } zeigen oder mit null entfernen. */
  setzeTipp(p) {
    this.tipp = p;
    this.zeichnen();
  }

  /** Hebt eine Lösung hervor: { typ, element, klick, richtig, teil, naechster, entfernungText, label, labelPunkt }. */
  setzeMarkierung(m) {
    this.markierung = m;
    this.loesungsPfad = null;
    if (m) {
      const el = m.element;
      if (m.typ === "ortsteil" || (m.typ === "ort" && el.geomtyp === "flaeche")) {
        this.loesungsPfad = { flaeche: pfad(el.geom, true) };
      } else if (m.typ === "strasse" || m.typ === "linie" || (m.typ === "ort" && el.geomtyp === "linie")) {
        this.loesungsPfad = { linie: pfad(el.geom, false) };
      }
    }
    this.zeichnen();
  }

  // ------------------------------------------------------------- Zeichnen
  zeichnen() {
    if (this.zeichnenGeplant || !this.ansicht) return;
    this.zeichnenGeplant = true;
    requestAnimationFrame(() => {
      this.zeichnenGeplant = false;
      this.jetztZeichnen();
    });
  }

  jetztZeichnen() {
    const { ctx, dpr } = this;
    const { s, cx, cy } = this.ansicht;
    const F = FARBEN;
    this.grundkarteZeigen();

    // Ab hier in Kartenmetern zeichnen
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (this.w / 2 - cx * s), dpr * (this.h / 2 - cy * s));
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    const z = strichFaktor(s);
    const px = (p) => p / s;

    this.hoverZeichnen(px, z);
    // Gesetzter Tipp: blauer Punkt mit Ring (die Auswertung färbt ihn später grün/rot)
    if (this.tipp) {
      const { x, y } = this.tipp;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(x, y, px(13), 0, Math.PI * 2);
      ctx.strokeStyle = F.rahmen;
      ctx.lineWidth = px(1.5);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, px(6.5), 0, Math.PI * 2);
      ctx.fillStyle = F.rahmen;
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = px(2.5);
      ctx.stroke();
    }
    if (this.markierung) this.markierungZeichnen(px, z);
    else if (this.uebersicht) this.uebersichtZeichnen(px);
    this.kartenrahmen();
  }

  /*
   * Grundkarte (alle Ebenen ohne Tipp, Lösung und Rahmen) liegt fertig gezeichnet in einem
   * Zwischenspeicher mit Rand. Beim Ziehen und Zoomen wird nur dieses Bild verschoben und
   * skaliert; kurz nach der letzten Bewegung wird es scharf neu gezeichnet. Nur wenn der
   * Ausschnitt den Rand verlässt oder zu stark gezoomt wird, muss sofort neu gezeichnet werden.
   */
  grundkarteZeigen() {
    const { ctx, dpr } = this;
    const v = this.ansicht;
    let g = this.grund;
    const k = g ? v.s / g.s : 0;
    const passt = g?.gueltig && k > 0.5 && k < 3
      && v.cx - this.w / 2 / v.s >= g.x0 && v.cx + this.w / 2 / v.s <= g.x1
      && v.cy - this.h / 2 / v.s >= g.y0 && v.cy + this.h / 2 / v.s <= g.y1;
    clearTimeout(this.scharfZeit);
    if (!passt) g = this.grundkarteBauen(v);
    else if (g.s !== v.s || g.cx !== v.cx || g.cy !== v.cy) {
      this.scharfZeit = setTimeout(() => {
        this.grundkarteBauen(this.ansicht);
        this.zeichnen();
      }, 140);
    }
    const f = v.s / g.s;
    const x = (this.w / 2 + (g.x0 - v.cx) * v.s) * dpr;
    const y = (this.h / 2 + (g.y0 - v.cy) * v.s) * dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (f === 1) ctx.drawImage(g.canvas, Math.round(x), Math.round(y));
    else ctx.drawImage(g.canvas, x, y, g.canvas.width * f, g.canvas.height * f);
  }

  grundkarteBauen(v) {
    const dpr = this.dpr;
    const GRENZE = 4096; // Gerätepixel je Seite, auch ältere Handys schaffen das
    const rand = Math.max(0, Math.min(
      Math.round(0.4 * Math.max(this.w, this.h)),
      Math.floor((GRENZE / dpr - this.w) / 2),
      Math.floor((GRENZE / dpr - this.h) / 2),
    ));
    const w = this.w + 2 * rand, h = this.h + 2 * rand;
    const c = (this.grundCanvas ??= document.createElement("canvas"));
    const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
    if (c.width !== bw || c.height !== bh) {
      c.width = bw;
      c.height = bh;
    }
    this.ebenenZeichnen(c.getContext("2d"), v, w, h);
    return (this.grund = {
      canvas: c, gueltig: true, s: v.s, cx: v.cx, cy: v.cy,
      x0: v.cx - w / 2 / v.s, x1: v.cx + w / 2 / v.s,
      y0: v.cy - h / 2 / v.s, y1: v.cy + h / 2 / v.s,
    });
  }

  /** Alle Kartenebenen für die Ansicht v auf eine Fläche von w × h Pixeln zeichnen. */
  ebenenZeichnen(ctx, v, w, h) {
    const { dpr, ebenen: e } = this;
    const { s, cx, cy } = v;
    const F = FARBEN;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = F.hintergrund;
    ctx.fillRect(0, 0, w, h);

    // Ab hier in Kartenmetern zeichnen
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (w / 2 - cx * s), dpr * (h / 2 - cy * s));
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    const z = strichFaktor(s);
    const px = (p) => p / s;
    // Sichtbarer Ausschnitt in Kartenmetern, mit Luft für breite Striche
    const luft = px(12);
    const sicht = {
      s,
      x0: cx - w / 2 / s - luft, x1: cx + w / 2 / s + luft,
      y0: cy - h / 2 / s - luft, y1: cy + h / 2 / s + luft,
    };
    const pfadeVon = (e) => (e instanceof Ebene ? e.pfade(sicht) : [e]);
    const strich = (ebene, farbe, breitePx, strichel) => {
      ctx.strokeStyle = farbe;
      ctx.lineWidth = px(breitePx);
      ctx.setLineDash(strichel ? strichel.map((d) => px(d)) : []);
      for (const p of pfadeVon(ebene)) ctx.stroke(p);
    };
    const fuellen = (ebene, farbe, regel = "evenodd") => {
      ctx.fillStyle = farbe;
      for (const p of pfadeVon(ebene)) ctx.fill(p, regel);
    };

    const opt = this.optionen;
    fuellen(e.stadt, F.stadt, "nonzero");
    if (opt.kleingaerten) fuellen(e.kleingarten, F.kleingarten);
    if (opt.gruen) {
      fuellen(e.friedhof, F.friedhof);
      fuellen(e.park, F.park);
      fuellen(e.wald, F.wald);
      fuellen(e.naturFlaeche, F.park, "nonzero");
    }
    if (opt.gewaesser) {
      fuellen(e.wasser, F.wasser);
      fuellen(e.flussflaeche, F.wasser);
      strich(e.bach, F.wasserLinie, 0.8 * z);
      strich(e.fluss, F.wasserLinie, 1.6 * z);
    }

    // Straßen (kleine nur, wenn nicht ganz herausgezoomt)
    if (s > 0.05) strich(e.strZufahrt, F.strasseKlein, 0.4 * z);
    strich(e.strKlein, F.strasseKlein, 0.6 * z);
    strich(e.strMittel, F.strasseMittel, 1.0 * z);
    strich(e.strGross, F.strasseGross, 1.5 * z);
    strich(e.autobahn, F.autobahn, 2.2 * z);
    strich(e.piste, F.autobahn, 4 * z);
    strich(e.bahn, F.bahn, 0.8 * z, [3 * z, 2 * z]);

    if (opt.ortsteilgrenzen) strich(e.ortsteile, F.ortsteilgrenze, 1.4, [6, 3]);
    strich(e.stadtgrenze, F.stadtgrenze, 1.6);

    // ÖPNV
    if (opt.linien) {
      strich(e.bus, F.bus, 0.9 * z);
      strich(e.sbahn, F.sbahn, 1.4 * z, [5 * z, 3 * z]);
      strich(e.tram, F.tram, 1.8 * z);
    }

    // Kleine Kreise (Sehenswertes, Berge …) und Quadrate (Bahnhöfe) in Kartenmetern
    // Radius auf 0,1 px gerundet, damit die fertigen Pfade beim Verschieben wiederverwendet werden
    const gespeichert = (punkte, r, art, bauen) => {
      const rr = Math.round(r * s * 10) / 10 / s;
      const schluessel = `${art}|${rr}`;
      let fach = this.punktPfade.get(punkte);
      if (!fach) this.punktPfade.set(punkte, (fach = new Map()));
      if (!fach.has(schluessel)) {
        if (fach.size > 8) fach.clear();
        fach.set(schluessel, bauen(rr));
      }
      return fach.get(schluessel);
    };
    const kreise = (punkte, r) => gespeichert(punkte, r, "kreis", (r) => {
      const pp = new Path2D();
      for (const [x, y] of punkte) {
        pp.moveTo(x + r, y);
        pp.arc(x, y, r, 0, Math.PI * 2);
      }
      return pp;
    });
    const quadrate = (punkte, r) => gespeichert(punkte, r, "quadrat", (r) => {
      const pp = new Path2D();
      for (const [x, y] of punkte) pp.rect(x - r, y - r, r * 2, r * 2);
      return pp;
    });

    // Berge und andere "Natur"-Orte als grüne Punkte (Ebene Grünflächen)
    if (opt.gruen && this.naturPunkte.length) {
      ctx.setLineDash([]);
      const pp = kreise(this.naturPunkte, px(Math.max(3, Math.min(5, 2 + s * 4))));
      fuellen(pp, F.parkHover, "nonzero");
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = px(1.2);
      ctx.stroke(pp);
    }

    // Sehenswertes in Lila
    if (opt.orte) {
      ctx.setLineDash([]);
      fuellen(e.orteFlaeche, F.orte + "55", "nonzero");
      strich(e.orteFlaeche, F.orte, 1.2);
      strich(e.orteLinie, F.orte, 2.5);
      const pp = kreise(this.ortePunkte, px(Math.max(3, Math.min(5, 2 + s * 4))));
      fuellen(pp, F.orte, "nonzero");
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = px(1.2);
      ctx.stroke(pp);
    }

    // Bus- und Straßenbahnhaltestellen als kleine weiße Kreise, sobald man nah genug dran ist
    const r = px(Math.min(3.5, 1.5 + s));
    if (opt.haltestellen && s > 0.35) {
      ctx.setLineDash([]);
      const hs = kreise(this.haltePunkte, r);
      ctx.fillStyle = "#fff";
      ctx.strokeStyle = F.haltestelle;
      ctx.lineWidth = px(1);
      ctx.fill(hs);
      ctx.stroke(hs);
    }

    // Bahnhöfe: Bahnhofsgelände als Fläche, S-Bahnhöfe und Bahnhöfe als dunkle Quadrate (immer sichtbar)
    if (opt.bahnhoefe) {
      ctx.setLineDash([]);
      fuellen(e.bahnhofFlaeche, F.haltestelle + "33", "nonzero");
      strich(e.bahnhofFlaeche, F.haltestelle, 1.2);
      const sb = quadrate(this.bahnhofQuadratPunkte, r * 1.2);
      ctx.fillStyle = F.haltestelle;
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = px(1);
      ctx.fill(sb);
      ctx.stroke(sb);
    }
  }

  markierungZeichnen(px, z) {
    const m = this.markierung;
    if (!m) return;
    const { ctx } = this;
    const F = FARBEN;
    ctx.setLineDash([]);
    const el = m.element;

    // --- Lösung
    if (this.loesungsPfad?.flaeche) {
      ctx.fillStyle = F.loesung + "40";
      ctx.fill(this.loesungsPfad.flaeche, "evenodd");
      ctx.strokeStyle = F.loesung;
      ctx.lineWidth = px(2.5);
      ctx.stroke(this.loesungsPfad.flaeche);
    }
    if (this.loesungsPfad?.linie) {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = px(8);
      ctx.stroke(this.loesungsPfad.linie);
      ctx.strokeStyle = F.loesung;
      ctx.lineWidth = px(4.5);
      ctx.stroke(this.loesungsPfad.linie);
    }
    const kreis = (x, y, rPx, fuell, rand, randPx = 2) => {
      ctx.beginPath();
      ctx.arc(x, y, px(rPx), 0, Math.PI * 2);
      if (fuell) {
        ctx.fillStyle = fuell;
        ctx.fill();
      }
      if (rand) {
        ctx.strokeStyle = rand;
        ctx.lineWidth = px(randPx);
        ctx.stroke();
      }
    };
    if (m.typ === "haltestelle") {
      for (const [x, y] of el.punkte) kreis(x, y, 7, F.loesung, "#fff", 2);
    }
    if (m.typ === "ort" && el.geomtyp === "punkt") {
      // Toleranzkreis + Punkt
      ctx.beginPath();
      ctx.arc(el.x, el.y, Math.max(el.radius_m, px(10)), 0, Math.PI * 2);
      ctx.fillStyle = F.loesung + "30";
      ctx.fill();
      ctx.strokeStyle = F.loesung;
      ctx.lineWidth = px(1.5);
      ctx.stroke();
      kreis(el.x, el.y, 5, F.loesung, "#fff", 2);
    }

    // --- ab hier in Bildschirmkoordinaten
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const k = m.klick;
    const daneben = k && !m.richtig && m.naechster;
    const [ax, ay] = k ? this.zuBild(k.x, k.y) : [];
    const [bx, by] = daneben ? this.zuBild(m.naechster.x, m.naechster.y) : [];
    this.andereZeichnen(true);
    if (daneben) abstandsLinie(ctx, ax, ay, bx, by);

    const text = (t, x, y, opt = {}) => {
      ctx.font = `${opt.gewicht || 600} ${opt.groesse || 14}px ${SCHRIFT}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineWidth = 4;
      ctx.strokeStyle = "rgba(255,255,255,0.95)";
      ctx.strokeText(t, x, y);
      ctx.fillStyle = opt.farbe || FARBEN.rahmenText;
      ctx.fillText(t, x, y);
    };
    if (m.label) {
      const [lx, ly] = this.zuBild(m.labelPunkt.x, m.labelPunkt.y);
      text(m.label, lx, ly - 18, { groesse: 15, gewicht: 700, farbe: F.loesung });
    }
    if (daneben && Math.hypot(bx - ax, by - ay) > 70) this.entfernungsKasten(m.entfernungText, (ax + bx) / 2, (ay + by) / 2);
    if (k) pinZeichnen(ctx, ax, ay, m.richtig ? F.richtig : m.teil ? F.teil : F.falsch);
  }

  /**
   * Mitspieler (Bildschirmkoordinaten): gestrichelte Linie in ihrer Farbe zum nächsten Punkt der Lösung,
   * mit Namen auch die Entfernung darauf, und ein runder Marker mit Anfangsbuchstaben – rund, damit er
   * sich klar von den eigenen Pins unterscheidet.
   */
  andereZeichnen(mitNamen) {
    if (!this.andere.length) return;
    const { ctx } = this;
    const r = mitNamen ? 10 : 8;
    const breite = mitNamen ? 3 : 2.25;
    ctx.save();
    ctx.lineCap = "round";
    const kaesten = [];
    const imKasten = new Set(); // Entfernung steht auf der Linie, nicht neben dem Namen
    for (const a of this.andere) {
      if (a.richtig) continue;
      const [ax, ay] = this.zuBild(a.x, a.y), [bx, by] = this.zuBild(a.nx, a.ny);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.setLineDash([]);
      ctx.strokeStyle = "rgba(255,255,255,0.9)";
      ctx.lineWidth = breite + 3.5;
      ctx.stroke();
      ctx.setLineDash([breite * 2.5, breite * 2]);
      ctx.strokeStyle = a.farbe;
      ctx.lineWidth = breite;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(bx, by, breite + 1, 0, Math.PI * 2);
      ctx.fillStyle = a.farbe;
      ctx.fill();
      // Entfernung auf der Linie, wenn genug Platz ist (wie beim eigenen Tipp)
      if (mitNamen && a.entfernung && Math.hypot(bx - ax, by - ay) > 90) {
        kaesten.push([a, (ax + bx) / 2, (ay + by) / 2]);
        imKasten.add(a);
      }
    }
    for (const [a, x, y] of kaesten) this.entfernungsKasten(a.entfernung, x, y, a.farbe);
    ctx.setLineDash([]);
    for (const a of this.andere) {
      const [x, y] = this.zuBild(a.x, a.y);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.shadowColor = "rgba(0, 0, 0, 0.3)";
      ctx.shadowBlur = 3;
      ctx.shadowOffsetY = 1;
      ctx.fillStyle = a.farbe;
      ctx.fill();
      ctx.shadowColor = "transparent";
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = "#fff";
      ctx.font = `700 ${mitNamen ? 12 : 10}px ${SCHMAL}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(a.kuerzel, x, y + 0.5);
      if (mitNamen && a.name) {
        // Kurze Linie: Entfernung neben dem Namen („Dora · 620 m“, „Dora · Volltreffer“)
        const zusatz = a.richtig ? "Volltreffer" : imKasten.has(a) ? "" : a.entfernung;
        const text = zusatz ? `${a.name} · ${zusatz}` : a.name;
        ctx.font = `600 13px ${SCHRIFT}`;
        ctx.textAlign = "left";
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = "rgba(255,255,255,0.95)";
        ctx.strokeText(text, x + r + 4, y);
        ctx.fillStyle = a.farbe;
        ctx.fillText(text, x + r + 4, y);
      }
    }
    ctx.restore();
  }

  /** Entfernung als kleiner Kasten auf der Abstandslinie (blau oder in der Farbe eines Mitspielers). */
  entfernungsKasten(t, x, y, farbe = FARBEN.rahmen) {
    const { ctx } = this;
    ctx.font = `600 13px ${SCHRIFT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const b = ctx.measureText(t).width + 12, h = 20;
    ctx.fillStyle = farbe;
    ctx.fillRect(Math.round(x - b / 2), Math.round(y - h / 2), Math.round(b), h);
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(Math.round(x - b / 2), Math.round(y - h / 2), Math.round(b), h);
    ctx.fillStyle = "#fff";
    ctx.fillText(t, x, y + 1);
  }

  /** Legt fest, was beim Überfahren hervorgehoben werden darf (passend zur aktuellen Frage). */
  setzeHoverModus(modus) {
    this.hoverModus = modus;
    this.schild.hidden = true;
    if (this.hover) {
      this.hover = null;
      this.zeichnen();
    }
  }

  /** Hervorhebung des Objekts unter dem Mauszeiger (ggf. mit all seinen Teilstücken). */
  hoverZeichnen(px, z) {
    const h = this.hover;
    if (!h || h.art === "keine") return;
    const { ctx } = this;
    ctx.setLineDash([]);
    if (h.art === "punkte") {
      ctx.fillStyle = h.farbe;
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = px(2);
      for (const [x, y] of h.punkte) {
        ctx.beginPath();
        ctx.arc(x, y, px(6), 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      return;
    }
    // Teilstücke: entweder nur das Objekt selbst oder die ganze Gruppe (z. B. alle Abschnitte eines Flusses)
    const teile = h.gruppe || [h.el];
    const sichtbar = (el) => !el.art || this.ebeneSichtbar(el.art);
    const flaechen = teile.filter((el) => sichtbar(el) && (el.typ ? el.typ === "flaeche" : h.art === "flaeche"));
    const linien = teile.filter((el) => sichtbar(el) && !flaechen.includes(el));
    for (const el of flaechen) {
      el._pfad ??= pfad(el.geom, true);
      ctx.fillStyle = h.farbe + "26";
      ctx.fill(el._pfad, "evenodd");
      ctx.strokeStyle = h.farbe;
      ctx.lineWidth = px(2.2);
      ctx.stroke(el._pfad);
    }
    for (const breite of [3.6 * z + 4, 3.6 * z]) {
      ctx.strokeStyle = breite > 3.6 * z ? "rgba(255,255,255,0.9)" : h.farbe;
      ctx.lineWidth = px(breite);
      for (const el of linien) {
        el._pfad ??= pfad(el.geom, false);
        ctx.stroke(el._pfad);
      }
    }
  }

  /** Ist die Kartenebene dieses Hintergrund-Objekts eingeschaltet? */
  ebeneSichtbar(art) {
    const o = this.optionen;
    if (art === "kleingarten") return o.kleingaerten;
    if (["park", "wald", "friedhof"].includes(art)) return o.gruen;
    if (["wasser", "fluss", "bach", "flussflaeche"].includes(art)) return o.gewaesser;
    return true;
  }

  /** Was liegt unter dem Mauszeiger (Bildschirmkoordinaten)? */
  hoverPruefen(sx, sy) {
    const [x, y] = this.zuKarte(sx, sy);
    const neu = this.treffer.bei(x, y, {
      tol: 7 / this.ansicht.s, s: this.ansicht.s, modus: this.hoverModus, opt: this.optionen,
    });
    const kennung = (h) => h?.schluessel ?? h?.gruppe ?? h?.el;
    if (kennung(neu) !== kennung(this.hover)) {
      this.hover = neu;
      this.zeichnen();
    }
  }

  /** Namensschild neben dem Mauszeiger (nur auf dem Startbildschirm). */
  schildZeigen(cx, cy) {
    const h = this.hover;
    if (this.hoverModus?.typ !== "alles" || !h?.name) {
      this.schild.hidden = true;
      return;
    }
    if (this.schild.dataset.fuer !== h.name + "|" + h.zuordnung) {
      this.schild.dataset.fuer = h.name + "|" + h.zuordnung;
      const name = document.createElement("strong");
      name.textContent = h.name;
      const zu = document.createElement("span");
      zu.textContent = h.zuordnung;
      this.schild.replaceChildren(name, zu);
    }
    this.schild.hidden = false;
    // rechts unterhalb des Zeigers, am Fensterrand nach innen klappen
    const b = this.schild.offsetWidth, hoehe = this.schild.offsetHeight;
    const links = cx + 16 + b > window.innerWidth ? cx - 12 - b : cx + 16;
    const oben = cy + 20 + hoehe > window.innerHeight ? cy - 12 - hoehe : cy + 20;
    this.schild.style.transform = `translate(${Math.round(links)}px, ${Math.round(oben)}px)`;
  }

  /** Alle Ergebnisse einer Runde auf einmal: Lösungen (pink), Abstandslinien, nummerierte Pins. */
  uebersichtZeichnen(px) {
    const { ctx } = this;
    const F = FARBEN;
    ctx.setLineDash([]);
    // 1. Lösungen
    for (const e of this.uebersicht) {
      const el = e.element;
      const flaeche = e.typ === "ortsteil" || (e.typ === "ort" && el.geomtyp === "flaeche");
      const linie = e.typ === "strasse" || e.typ === "linie" || (e.typ === "ort" && el.geomtyp === "linie");
      if (flaeche || linie) {
        el._pfadUebersicht ??= pfad(el.geom, flaeche);
        if (flaeche) {
          ctx.fillStyle = F.loesung + "2e";
          ctx.fill(el._pfadUebersicht, "evenodd");
          ctx.strokeStyle = F.loesung;
          ctx.lineWidth = px(1.5);
        } else {
          ctx.strokeStyle = F.loesung;
          ctx.lineWidth = px(3);
        }
        ctx.stroke(el._pfadUebersicht);
      } else {
        const punkte = e.typ === "haltestelle" ? el.punkte : [[el.x, el.y]];
        ctx.fillStyle = F.loesung;
        for (const [x, y] of punkte) {
          ctx.beginPath();
          ctx.arc(x, y, px(4.5), 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    // 2. Mitspieler, Abstandslinien und nummerierte Pins (in Bildschirmkoordinaten)
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.andereZeichnen(false);
    for (const e of this.uebersicht) {
      if (e.richtig) continue;
      abstandsLinie(ctx, ...this.zuBild(e.klick.x, e.klick.y), ...this.zuBild(e.naechster.x, e.naechster.y), 2);
    }
    for (const e of this.uebersicht) {
      pinZeichnen(ctx, ...this.zuBild(e.klick.x, e.klick.y), e.richtig ? F.richtig : e.teil ? F.teil : F.falsch, e.nr);
    }
  }

  /** Kartenrahmen wie auf einem gedruckten Stadtplan: Planquadrate, Gitter, Maßstab. */
  kartenrahmen() {
    const { ctx } = this;
    const F = FARBEN;
    const B = this.rahmenBreite;
    const r = this.daten.meta.stadtRahmen || this.daten.meta.rahmen;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.setLineDash([]);
    const G = PLANQUADRAT_M;
    const [mx0, my0] = this.zuKarte(0, 0);
    const [mx1, my1] = this.zuKarte(this.w, this.h);
    const spalten = [], zeilen = [];
    for (let i = Math.floor((mx0 - r[0]) / G); r[0] + i * G <= mx1; i++) spalten.push(i);
    for (let i = Math.floor((my0 - r[1]) / G); r[1] + i * G <= my1; i++) zeilen.push(i);

    ctx.strokeStyle = this.optionen.planquadrate ? F.gitter : "transparent";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const i of spalten) {
      const [x] = this.zuBild(r[0] + i * G, 0);
      ctx.moveTo(Math.round(x) + 0.5, B);
      ctx.lineTo(Math.round(x) + 0.5, this.h);
    }
    for (const i of zeilen) {
      const [, y] = this.zuBild(0, r[1] + i * G);
      ctx.moveTo(B, Math.round(y) + 0.5);
      ctx.lineTo(this.w, Math.round(y) + 0.5);
    }
    ctx.stroke();
    if (!B) return;

    // Leisten
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, this.w, B);
    ctx.fillRect(0, 0, B, this.h);
    ctx.strokeStyle = F.rahmen;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(B - 1, B - 1);
    ctx.lineTo(this.w, B - 1);
    ctx.moveTo(B - 1, B - 1);
    ctx.lineTo(B - 1, this.h);
    ctx.stroke();

    // Planquadrate nur innerhalb des Stadtgebiets beschriften, bei kleiner Ansicht nur jedes n-te
    const anzahlSpalten = Math.ceil((r[2] - r[0]) / G), anzahlZeilen = Math.ceil((r[3] - r[1]) / G);
    const jedes = Math.max(1, Math.ceil(16 / (G * this.ansicht.s)));
    ctx.font = `600 14px ${SCHMAL}`;
    ctx.fillStyle = F.rahmenText;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 1;
    ctx.strokeStyle = F.rahmen;
    for (const i of spalten) {
      const [xa] = this.zuBild(r[0] + i * G, 0);
      const [xb] = this.zuBild(r[0] + (i + 1) * G, 0);
      ctx.beginPath();
      ctx.moveTo(Math.round(xa) + 0.5, B - 7);
      ctx.lineTo(Math.round(xa) + 0.5, B);
      ctx.stroke();
      if (i < 0 || i >= Math.min(26, anzahlSpalten) || i % jedes) continue;
      const mitte = Math.max(B + 10, Math.min(this.w - 10, (xa + xb) / 2));
      if (xb > B && xa < this.w) ctx.fillText(String.fromCharCode(65 + i), mitte, B / 2 + 1);
    }
    for (const i of zeilen) {
      const [, ya] = this.zuBild(0, r[1] + i * G);
      const [, yb] = this.zuBild(0, r[1] + (i + 1) * G);
      ctx.beginPath();
      ctx.moveTo(B - 7, Math.round(ya) + 0.5);
      ctx.lineTo(B, Math.round(ya) + 0.5);
      ctx.stroke();
      if (i < 0 || i >= anzahlZeilen || i % jedes) continue;
      const mitte = Math.max(B + 10, Math.min(this.h - 10, (ya + yb) / 2));
      if (yb > B && ya < this.h) ctx.fillText(String(i + 1), B / 2, mitte);
    }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, B - 1, B - 1);

    // Maßstab
    const ziel = 90 / this.ansicht.s;
    const stufen = [50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000];
    const m = stufen.reduce((a, b) => (Math.abs(b - ziel) < Math.abs(a - ziel) ? b : a));
    const l = m * this.ansicht.s;
    const t = m >= 1000 ? `${m / 1000} km` : `${m} m`;
    ctx.font = `500 13px ${SCHRIFT}`;
    ctx.textAlign = "right";
    const tb = ctx.measureText(t).width;
    const x1 = this.w - 12, x0 = x1 - l, y = B / 2;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x0 - tb - 18, 1, l + tb + 24, B - 3);
    ctx.fillStyle = F.rahmenText;
    ctx.fillText(t, x0 - 8, y + 1);
    ctx.fillStyle = F.rahmen;
    ctx.fillRect(x0, y - 3, l / 2, 6);
    ctx.strokeStyle = F.rahmen;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x0, y - 3, l, 6);
  }
}
