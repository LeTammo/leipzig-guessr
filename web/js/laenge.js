/*
 * Länge von Straßen und Gewässern und der Längenfilter der eigenen Runde.
 *
 * Ein Filter ist ein Paar von Stufen [von, bis] aus LAENGEN (config.js), z. B. { strasse: [9, 19] }.
 * Fehlt ein Fragetyp darin, gilt keine Einschränkung.
 */
import { LAENGEN } from "./config.js";

const SCHRITT = 20;    // Meter zwischen den Messpunkten
const FAHRBAHN = 35;   // so weit liegen parallele Fahrbahnen (oder Flussarme) höchstens auseinander
const ZELLE = 40;      // Suchgitter, größer als FAHRBAHN

const strecke = (z) => {
  let l = 0;
  for (let i = 2; i < z.length; i += 2) l += Math.hypot(z[i] - z[i - 2], z[i + 1] - z[i - 1]);
  return l;
};

/**
 * Länge aus Linienzügen, parallele Stücke nur einmal gezählt. Getrennte Fahrbahnen sind in OSM zwei Linien,
 * einfach addiert wäre die Prager Straße 12 statt 7 km lang.
 */
function linienLaenge(zuege) {
  if (zuege.length === 1) return strecke(zuege[0]);
  const gitter = new Map(); // "Spalte,Zeile" → Messpunkte der bisherigen Linienzüge
  const doppelt = (x, y, ux, uy) => {
    const sp = Math.floor(x / ZELLE), ze = Math.floor(y / ZELLE);
    for (let i = sp - 1; i <= sp + 1; i++) {
      for (let j = ze - 1; j <= ze + 1; j++) {
        for (const p of gitter.get(`${i},${j}`) || []) {
          const dx = p.x - x, dy = p.y - y;
          // gleiche Richtung, auf gleicher Höhe, seitlich höchstens FAHRBAHN entfernt
          if (Math.abs(p.ux * ux + p.uy * uy) > 0.9 && Math.abs(dx * ux + dy * uy) <= SCHRITT / 2 + 1
            && Math.abs(dx * uy - dy * ux) < FAHRBAHN) return true;
        }
      }
    }
    return false;
  };
  let summe = 0;
  const nachLaenge = zuege.map((z) => [strecke(z), z]).sort((a, b) => b[0] - a[0]);
  for (const [, z] of nachLaenge) {
    const neu = [];
    for (let i = 2; i < z.length; i += 2) {
      const dx = z[i] - z[i - 2], dy = z[i + 1] - z[i - 1], l = Math.hypot(dx, dy);
      if (!l) continue;
      const n = Math.ceil(l / SCHRITT), ux = dx / l, uy = dy / l;
      for (let k = 0; k < n; k++) {
        const x = z[i - 2] + (dx * (k + 0.5)) / n, y = z[i - 1] + (dy * (k + 0.5)) / n;
        if (!doppelt(x, y, ux, uy)) summe += l / n;
        neu.push({ x, y, ux, uy });
      }
    }
    for (const p of neu) {
      const zelle = `${Math.floor(p.x / ZELLE)},${Math.floor(p.y / ZELLE)}`;
      if (!gitter.has(zelle)) gitter.set(zelle, []);
      gitter.get(zelle).push(p);
    }
  }
  return summe;
}

/** Größte Ausdehnung einer Fläche: die „Länge“ eines Sees. */
function ausdehnung(ringe) {
  let max = 0;
  for (const r of ringe) {
    for (let i = 0; i < r.length; i += 2) {
      for (let j = i + 2; j < r.length; j += 2) max = Math.max(max, (r[i] - r[j]) ** 2 + (r[i + 1] - r[j + 1]) ** 2);
    }
  }
  return Math.sqrt(max);
}

const cache = new WeakMap();
/** Länge einer Straße oder eines Gewässers in Metern (Seen und Häfen: größte Ausdehnung). */
export function laengeVon(el) {
  if (!cache.has(el)) cache.set(el, el.geomtyp === "flaeche" ? ausdehnung(el.geom) : linienLaenge(el.geom));
  return cache.get(el);
}

/** Ist [von, bis] ein gültiges Stufenpaar für diesen Fragetyp? */
export function gueltigerBereich(typ, bereich) {
  const ende = LAENGEN[typ]?.length - 1;
  return Array.isArray(bereich) && bereich.length === 2 && bereich.every(Number.isInteger)
    && bereich[0] >= 0 && bereich[0] < bereich[1] && bereich[1] <= ende;
}

/** Nur die Filter, die wirklich etwas einschränken und deren Fragetyp gewählt ist – oder undefined. */
export function wirksameFilter({ typen, laengen }) {
  const paare = Object.keys(LAENGEN)
    .filter((t) => typen[t] && gueltigerBereich(t, laengen?.[t]) && (laengen[t][0] > 0 || laengen[t][1] < LAENGEN[t].length - 1))
    .map((t) => [t, [...laengen[t]]]);
  return paare.length ? Object.fromEntries(paare) : undefined;
}

export function passtInBereich(el, typ, [von, bis]) {
  const l = laengeVon(el);
  return l >= LAENGEN[typ][von] && l <= LAENGEN[typ][bis];
}

const meter = (m) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toLocaleString("de-DE", { maximumFractionDigits: 1 })} km`);

/** „500 m bis 2 km“, „ab 500 m“, „bis 2 km“. Mit `grenzen` [min, max] stehen an den Enden die echten Werte. */
export function bereichText(typ, [von, bis], grenzen) {
  const offenBis = bis === LAENGEN[typ].length - 1;
  if (grenzen) return `${meter(von ? LAENGEN[typ][von] : grenzen[0])} bis ${meter(offenBis ? grenzen[1] : LAENGEN[typ][bis])}`;
  if (offenBis) return `ab ${meter(LAENGEN[typ][von])}`;
  return von ? `${meter(LAENGEN[typ][von])} bis ${meter(LAENGEN[typ][bis])}` : `bis ${meter(LAENGEN[typ][bis])}`;
}
