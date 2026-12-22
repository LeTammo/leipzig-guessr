import { RUNDE, TOLERANZ, PUNKTE, FRAGETYPEN } from "./config.js";
import { punktInRingen, naechsterPunkt, abstandZuRahmen, formatEntfernung } from "./geometrie.js";
import { fragetext, fragetypDerKategorie } from "./arten.js";
import { neuerCode } from "./link.js";
import { laengeVon, passtInBereich } from "./laenge.js";

// Zuletzt gefragte Elemente, damit neue Runden möglichst andere Fragen bringen
const SPEICHER = "leipzig-spiel-zuletzt";
function zuletzt() {
  try {
    const liste = JSON.parse(localStorage.getItem(SPEICHER) || "[]");
    // Schlüssel → wie lange her (0 = zuletzt gefragt)
    const alter = new Map();
    liste.forEach((s, i) => { if (!alter.has(s)) alter.set(s, i); });
    return alter;
  } catch {
    return new Map();
  }
}
const GEDAECHTNIS = 300;
/** Merkt sich die Fragen einer gespielten Runde. */
export function merkeRunde(fragen) {
  try {
    const alt = JSON.parse(localStorage.getItem(SPEICHER) || "[]");
    const neu = fragen.map((f) => schluessel(f.typ, f.el));
    localStorage.setItem(SPEICHER, JSON.stringify([...neu, ...alt].slice(0, GEDAECHTNIS)));
  } catch {}
}

/** Zufallszahlen in [0, 1), festgelegt durch einen Code: gleicher Code, gleiche Runde. */
export function zufallAus(code) {
  let h = 1779033703 ^ code.length;
  for (let i = 0; i < code.length; i++) {
    h = Math.imul(h ^ code.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mischen(a, zufall) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(zufall() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export const LINIEN_ART = { tram: "Straßenbahn", bus: "Bus", sbahn: "S-Bahn" };

/** → { typ, el, art, text, name }; `art` ist ein Schlüssel aus ARTEN in config.js. */
export function frageFuer(typ, el) {
  let art, name = el.name;
  switch (typ) {
    case "ortsteil": art = "Stadtteil"; break;
    case "ort": art = el.kategorie; break;
    case "strasse": art = /platz$/i.test(name) ? "Platz" : "Straße"; break;
    case "haltestelle":
      art = el.sbahn ? "S-Bahnhof" : "Haltestelle";
      name = el.sbahn ? el.anzeigename : el.name;
      break;
    case "linie":
      art = LINIEN_ART[el.art];
      return { typ, el, art, text: fragetext(art, el.ref, true), name: `${art} ${el.ref}` };
    default:
      return null;
  }
  return { typ, el, art, text: fragetext(art, name), name };
}

function schluessel(typ, el) {
  return `${typ}:${el.id ?? el.name}`;
}

/**
 * Wie viele Fragen von welchem Typ? Verteilt `anzahl` anteilig nach den
 * Gewichten in RUNDE.verteilung auf die ausgewählten Typen (größte Reste zuerst).
 */
export function verteilung(typen, anzahl) {
  const gewichte = typen.map((t) => RUNDE.verteilung[t] || 1);
  const summe = gewichte.reduce((a, b) => a + b, 0);
  const roh = gewichte.map((g) => (g / summe) * anzahl);
  const ganz = roh.map(Math.floor);
  let rest = anzahl - ganz.reduce((a, b) => a + b, 0);
  const nachRest = roh.map((r, i) => [r - Math.floor(r), i]).sort((a, b) => b[0] - a[0]);
  for (const [, i] of nachRest) {
    if (rest-- <= 0) break;
    ganz[i]++;
  }
  return Object.fromEntries(typen.map((t, i) => [t, ganz[i]]));
}

/**
 * Sammelt je Fragetyp (siehe FRAGETYPEN in config.js) alle Elemente, die gefragt werden
 * können. Ergebnis: { pools: {schluessel: [Elemente]}, elTyp: Map(Element → Auswertungstyp) }.
 */
const poolCache = new WeakMap();
function fragePools(daten) {
  if (!poolCache.has(daten)) poolCache.set(daten, fragePoolsBauen(daten));
  return poolCache.get(daten);
}
function fragePoolsBauen(daten) {
  // Element → Auswertungstyp (ein Fragetyp kann mehrere Quellen haben, z. B. Bahnhöfe)
  const elTyp = new Map();
  const ausQuelle = (q, ft) => {
    switch (q.typ) {
      case "ortsteil": return daten.ortsteile;
      case "linie": return daten.linien;
      // Straßen, die auch als Ort vorkommen (z. B. Augustusplatz), nur als Ort fragen.
      // Kleingartenvereine zählen nicht ("Kastanienallee" ist auch eine Straße).
      case "strasse": return daten.strassen.filter((s) => s.frage &&
        !daten.orte.some((o) => o.name === s.name && o.kategorie !== "Kleingarten"));
      case "haltestelle": return daten.haltestellen.filter((h) => h.frage && !!h.sbahn === !!q.sbahn);
      case "ort": return daten.orte.filter((o) => fragetypDerKategorie(o.kategorie) === ft.schluessel);
    }
    return [];
  };
  const elementeFuer = (ft) => {
    const teile = (ft.quellen || [ft]).map((q) => {
      const liste = ausQuelle(q, ft);
      for (const el of liste) elTyp.set(el, q.typ);
      return liste;
    });
    let alle = teile.flat();
    // Gleicher Ort aus zwei Quellen (Bahnhofsgebäude und S-Bahnhof daneben): nur einmal fragen,
    // und zwar den Ort aus der Orteliste.
    const orte = alle.filter((el) => elTyp.get(el) === "ort");
    if (orte.length && alle.some((el) => elTyp.get(el) === "haltestelle")) {
      alle = alle.filter((el) => elTyp.get(el) !== "haltestelle" ||
        !orte.some((o) => el.punkte.some(([x, y]) => Math.hypot(x - o.x, y - o.y) < 400)));
    }
    return alle;
  };
  const pools = {};
  for (const ft of FRAGETYPEN) pools[ft.schluessel] = elementeFuer(ft);
  return { pools, elTyp };
}

/** Elemente je Fragetyp, die zu den Einstellungen passen (Länge, Art des Nahverkehrs), ohne Rücksicht auf die Auswahl der Typen. */
function gefiltertePools(daten, opt) {
  const { pools } = fragePools(daten);
  return Object.fromEntries(Object.entries(pools).map(([typ, pool]) => {
    if (typ === "linie" && opt.nahverkehr) return [typ, pool.filter((el) => opt.nahverkehr[el.art])];
    const bereich = opt.laengen?.[typ];
    return [typ, bereich ? pool.filter((el) => passtInBereich(el, typ, bereich)) : pool];
  }));
}

/**
 * Für die Rundenwahl: wie viele Fragen es je Typ gibt.
 * → { verfuegbar: { typ: Anzahl }, gesamt } (gesamt: über die gewählten Typen)
 */
export function rundenVorschau(daten, opt) {
  const verfuegbar = Object.fromEntries(Object.entries(gefiltertePools(daten, opt)).map(([t, pool]) => [t, pool.length]));
  const typen = Object.keys(verfuegbar).filter((t) => opt.typen[t] && verfuegbar[t]);
  return { verfuegbar, gesamt: typen.reduce((s, t) => s + verfuegbar[t], 0) };
}

/** Kürzeste und längste Straße bzw. Gewässer: [Meter, Meter]. */
export function laengenGrenzen(daten, typ) {
  const laengen = fragePools(daten).pools[typ].map(laengeVon);
  return laengen.length ? [Math.min(...laengen), Math.max(...laengen)] : null;
}

/**
 * Stellt eine neue Runde zusammen und bevorzugt dabei Fragen, die zuletzt nicht dran waren:
 * Von mehreren zufälligen Codes gewinnt der mit den wenigsten kürzlich gestellten Fragen.
 * → { code, fragen }
 */
export function zufallsRunde(daten, opt, versuche = 30) {
  const alter = zuletzt();
  let beste = null;
  for (let i = 0; i < versuche && beste?.strafe !== 0; i++) {
    const code = neuerCode(opt);
    const fragen = neueRunde(daten, opt, code);
    const strafe = fragen.reduce((summe, f) => {
      const a = alter.get(schluessel(f.typ, f.el));
      return summe + (a === undefined ? 0 : GEDAECHTNIS - a);
    }, 0);
    if (!beste || strafe < beste.strafe) beste = { code, fragen, strafe };
  }
  return { code: beste.code, fragen: beste.fragen };
}

/**
 * Stellt die Runde zu einem Code zusammen (gleiche Daten, gleicher Code, gleiche Einstellungen
 * → gleiche Fragen). opt = { fragen: Anzahl, typen: {ortsteil: true, …}, laengen?: {strasse: [von, bis]},
 *         nahverkehr?: {tram: true, …} }
 */
export function neueRunde(daten, opt, code) {
  const zufall = zufallAus(code);
  const { elTyp, pools: allePools } = fragePools(daten);
  const passend = gefiltertePools(daten, opt);
  const pools = {};
  for (const ft of FRAGETYPEN) {
    if (opt.typen[ft.schluessel] && passend[ft.schluessel].length) pools[ft.schluessel] = passend[ft.schluessel];
  }
  // Falls nichts Passendes ausgewählt ist: alle Fragetypen
  if (!Object.keys(pools).length) Object.assign(pools, allePools);
  const anteile = RUNDE.schwierigkeit;
  const fragen = [];
  const gewaehlt = new Set();
  const namen = new Set(); // derselbe Name soll nicht zweimal in einer Runde vorkommen

  const nimm = (kandidaten) => {
    const auswahl = kandidaten.filter((el) =>
      !gewaehlt.has(schluessel(elTyp.get(el), el)) && !(el.name && namen.has(el.name)));
    if (!auswahl.length) return false;
    const el = auswahl[Math.floor(zufall() * auswahl.length)];
    const typ = elTyp.get(el);
    gewaehlt.add(schluessel(typ, el));
    if (el.name) namen.add(el.name);
    fragen.push(frageFuer(typ, el));
    return true;
  };

  // Persönliche Orte (mit eigenem Text) zuerst einplanen
  let persoenlich = 0;
  const persoenlichIn = {};
  for (const [schl, pool] of Object.entries(pools)) {
    for (const el of mischen(pool.filter((o) => elTyp.get(o) === "ort" && o.text), zufall)) {
      if (persoenlich >= RUNDE.persoenlicheOrteProRunde) break;
      if (nimm([el])) {
        persoenlich++;
        persoenlichIn[schl] = (persoenlichIn[schl] || 0) + 1;
      }
    }
  }

  for (const [typ, anzahl] of Object.entries(verteilung(Object.keys(pools), opt.fragen))) {
    const pool = pools[typ];
    const n = anzahl - (persoenlichIn[typ] || 0);
    // Schwierigkeiten verteilen: zufällig nach den Anteilen in RUNDE.schwierigkeit
    for (let i = 0; i < n; i++) {
      const r = zufall();
      let summe = 0, stufe = 2;
      for (const [k, anteil] of Object.entries(anteile)) {
        summe += anteil;
        if (r < summe) {
          stufe = Number(k);
          break;
        }
      }
      // gewünschte Stufe, sonst die benachbarten
      const reihenfolge = [stufe, ...[1, 2, 3].filter((x) => x !== stufe).sort((a, b) => Math.abs(a - stufe) - Math.abs(b - stufe))];
      reihenfolge.some((st) => nimm(pool.filter((el) => el.schwierigkeit === st))) || nimm(pool);
    }
  }
  // Auffüllen, falls ein Typ zu wenig Daten hatte
  const typen = Object.keys(pools);
  let sicherung = 0;
  while (fragen.length < opt.fragen && typen.length && sicherung++ < 500) {
    nimm(pools[typen[Math.floor(zufall() * typen.length)]]);
  }
  for (const f of fragen) linienErgaenzen(daten, f);
  mischen(fragen, zufall);
  return fragen.slice(0, opt.fragen);
}

/** Haltestellen: die dort haltenden Linien merken (für den Abzug bei "falscher Linie"). */
function linienErgaenzen(daten, f) {
  if (f.typ === "haltestelle") f.linienEls = daten.linien.filter((l) => f.el.linien.includes(linienName(l)));
  return f;
}

/*
 * Stabile Schlüssel für Fragen. Die IDs von Stadtteilen, Straßen, Linien und Haltestellen werden
 * beim Bauen der Daten fortlaufend vergeben und ändern sich mit jedem Datenstand; die Namen sind
 * je Typ eindeutig und bleiben. Gespeicherte Runden und Antworten verweisen deshalb über diese
 * Schlüssel auf ihre Fragen – so bleibt eine Runde gleich, auch wenn die Daten neu gebaut werden.
 */
function schluesselVon(typ, el) {
  switch (typ) {
    case "ort": return `ort:${el.id}`;
    case "linie": return `linie:${el.art}:${el.ref}`;
    default: return `${typ}:${el.name}`;
  }
}

/** Stabiler Schlüssel einer Frage, z. B. "strasse:Brühl", "linie:tram:11", "ort:zoo-leipzig". */
export function frageSchluessel(frage) {
  return schluesselVon(frage.typ, frage.el);
}

const schluesselCache = new WeakMap();
function schluesselIndex(daten) {
  if (!schluesselCache.has(daten)) {
    const index = new Map();
    const listen = { ortsteil: daten.ortsteile, strasse: daten.strassen, linie: daten.linien, haltestelle: daten.haltestellen, ort: daten.orte };
    for (const [typ, liste] of Object.entries(listen)) for (const el of liste) index.set(schluesselVon(typ, el), { typ, el });
    schluesselCache.set(daten, index);
  }
  return schluesselCache.get(daten);
}
/** Gibt es das Element zu diesem Schlüssel noch? */
export function frageVorhanden(daten, schluessel) {
  return schluesselIndex(daten).has(schluessel);
}
/** Frage zu einem Schlüssel aus frageSchluessel – oder null, wenn es das Element nicht mehr gibt. */
export function frageAusSchluessel(daten, schluessel) {
  const t = typeof schluessel === "string" && schluesselIndex(daten).get(schluessel);
  return t ? linienErgaenzen(daten, frageFuer(t.typ, t.el)) : null;
}

/** Toleranz in Metern abhängig vom Zoom (s = Pixel pro Meter). */
function toleranz(meter, s) {
  return Math.max(meter, Math.min(TOLERANZ.pixel / s, meter * TOLERANZ.maxFaktor));
}

/**
 * Punkte für einen Abstand. Lange und große Ziele trifft man zufällig leichter, deshalb zählt der Abstand
 * dort etwas strenger: anteilig gemittelt mit dem Radius eines Kreises, der so groß ist wie der Streifen um das Ziel
 * (umfang = Randlänge, bei Linien beide Seiten). Sehr große Streifen wachsen langsamer, weil sie sich
 * überlappen und über die Stadtgrenze reichen.
 */
function punkteFuer(abstand, tol, umfang) {
  if (abstand <= tol) return PUNKTE.max;
  if (abstand >= PUNKTE.nullAb_m) return 0;
  const streifen = umfang * (abstand - tol) + Math.PI * (abstand * abstand - tol * tol);
  const gesaettigt = streifen / (1 + streifen / (PUNKTE.saettigung_km2 * 1e6)); // Überlappung, Stadtgrenze
  const ersatz = Math.sqrt(gesaettigt / Math.PI + tol * tol);
  const w = PUNKTE.laengenGewicht;
  const gewichtet = Math.pow(abstand, 1 - w) * Math.pow(ersatz, w);
  // Glockenkurve: nah am Ziel flach. So weit abgesenkt, dass sie bei nullAb_m die 0 erreicht statt lange auszulaufen
  const glocke = (m) => Math.pow(0.5, Math.pow(m / PUNKTE.haelfteBei_m, PUNKTE.kurve));
  const sockel = glocke(PUNKTE.nullAb_m);
  return ohneKleckerbetrag(Math.round((PUNKTE.knapp * (glocke(gewichtet - tol) - sockel)) / (1 - sockel)));
}

/** Ein paar einzelne Punkte für einen Tipp weit daneben gibt es nicht. */
const ohneKleckerbetrag = (punkte) => (punkte < PUNKTE.mindestens ? 0 : punkte);

// Übliche Randlänge je Ziel (Meter, siehe punkteFuer) für die Punkteregel. Bewusst nicht die des
// gefragten Ziels – sonst würde die Regel dessen Größe verraten.
const UEBLICHER_UMFANG = { ortsteil: 12000, strasse: 1200, linie: 30000, haltestelle: 0, punkt: 0, flaeche: 2000, wasserlinie: 12000 };

/** Kurz, wie es für diese Frage Punkte gibt: „Bis 35 m gibt es 100 Punkte, ab ca. 4 km keine Punkte.“. */
export function punkteRegel(frage) {
  const { typ, el } = frage;
  const flaeche = typ === "ortsteil" || (typ === "ort" && el.geomtyp === "flaeche");
  const tol = typ === "ort" ? el.radius_m
    : typ === "haltestelle" ? (el.sbahn ? TOLERANZ.sbahnhof_m : TOLERANZ.haltestelle_m)
      : TOLERANZ[`${typ}_m`];
  const umfang = UEBLICHER_UMFANG[typ === "ort" ? (el.geomtyp === "linie" ? "wasserlinie" : el.geomtyp) : typ];
  let nullAb = 1;
  while (punkteFuer(nullAb * 1000, tol, umfang) > 0) nullAb += 0.1;
  const voll = flaeche && !tol ? "Im Gebiet" : `Bis ${tol} m`;
  return `${voll} gibt es ${PUNKTE.max} Punkte, ab ca. ${Math.round(nullAb)} km keine Punkte.`;
}

/** Gesamtlänge aller Linienzüge in Metern. */
function laenge(zuege, geschlossen) {
  let summe = 0;
  for (const z of zuege) {
    for (let i = 2; i < z.length; i += 2) summe += Math.hypot(z[i] - z[i - 2], z[i + 1] - z[i - 1]);
    if (geschlossen && z.length > 2) summe += Math.hypot(z[0] - z.at(-2), z[1] - z.at(-1));
  }
  return summe;
}

/** Bezeichnung einer Linie wie in haltestellen.linien ("Tram 11", "Bus 60", "S1"). */
function linienName(l) {
  return l.art === "tram" ? `Tram ${l.ref}` : l.art === "bus" ? `Bus ${l.ref}` : l.ref;
}

/**
 * Wertet einen Klick aus (s = Zoom in Pixel pro Meter).
 * → { richtig, punkte, abstand, naechster: {x, y}, entfernungText }
 */
export function auswerten(frage, x, y, s) {
  const el = frage.el;
  let naechster, tol, umfang = 0;

  switch (frage.typ) {
    case "ortsteil": {
      const drin = punktInRingen(x, y, el.geom);
      naechster = drin ? { d: 0, x, y } : naechsterPunkt(x, y, el.geom, true);
      tol = TOLERANZ.ortsteil_m;
      umfang = el._umfang ??= laenge(el.geom, true);
      break;
    }
    case "ort": {
      if (el.geomtyp === "flaeche") {
        const drin = punktInRingen(x, y, el.geom);
        naechster = drin ? { d: 0, x, y } : naechsterPunkt(x, y, el.geom, true);
        umfang = el._umfang ??= laenge(el.geom, true);
      } else {
        naechster = naechsterPunkt(x, y, el.geom, false);
        if (el.geomtyp === "linie") umfang = el._umfang ??= 2 * laenge(el.geom, false);
      }
      tol = toleranz(el.radius_m, s);
      break;
    }
    case "strasse":
      naechster = naechsterPunkt(x, y, el.geom, false);
      tol = toleranz(TOLERANZ.strasse_m, s);
      umfang = el._umfang ??= 2 * laenge(el.geom, false);
      break;
    case "linie":
      naechster = naechsterPunkt(x, y, el.geom, false);
      tol = toleranz(TOLERANZ.linie_m, s);
      umfang = el._umfang ??= 2 * laenge(el.geom, false);
      break;
    case "haltestelle":
      naechster = naechsterPunkt(x, y, el.punkte, false);
      tol = toleranz(el.sbahn ? TOLERANZ.sbahnhof_m : TOLERANZ.haltestelle_m, s);
      break;
  }
  let punkte = punkteFuer(naechster.d, tol, umfang);
  // Haltestelle knapp verfehlt: Abzug, wenn der Klick nicht an einer der dort haltenden Linien liegt
  if (frage.typ === "haltestelle" && punkte > 0 && punkte < PUNKTE.max && frage.linienEls?.length) {
    const nah = toleranz(PUNKTE.linieNah_m, s);
    const anLinie = frage.linienEls.some((l) => naechsterPunkt(x, y, l.geom, false).d <= nah);
    if (!anLinie) punkte = ohneKleckerbetrag(punkte - PUNKTE.abzugFalscheLinie);
  }
  return {
    richtig: punkte === PUNKTE.max, punkte, abstand: naechster.d, naechster,
    entfernungText: formatEntfernung(naechster.d),
  };
}

/** In welchem Ortsteil liegt der Punkt? */
export function ortsteilBei(daten, x, y) {
  for (const o of daten.ortsteile) {
    if (abstandZuRahmen(x, y, o.rahmen) === 0 && punktInRingen(x, y, o.geom)) return o;
  }
  return null;
}

/** Nächste Straße zum Punkt. */
export function strasseBei(daten, x, y, maxAbstand = 60) {
  let best = null;
  for (const st of daten.strassen) {
    if (abstandZuRahmen(x, y, st.rahmen) > maxAbstand) continue;
    const n = naechsterPunkt(x, y, st.geom, false);
    if (n.d <= maxAbstand && (!best || n.d < best.d)) best = { d: n.d, strasse: st };
  }
  return best?.strasse || null;
}
