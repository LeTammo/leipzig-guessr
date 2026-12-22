/*
 * Jede Runde hat einen Link: ?tag=JJJJ-MM-TT für die Tagesrunde (Standardwerte) oder ?runde=<code>.
 *
 * Der Code enthält die ganze Runde: 3 Zeichen für Fragenzahl und Fragetypen, dann 6 zufällige Zeichen.
 * Die ersten 3 Zeichen sind eine Zahl zur Basis 31: (fragen − 5) · 1024 + Bitmaske der Fragetypen.
 * Ist die Auswahl eingeschränkt, folgen 5 weitere Zeichen: je Typ aus FILTER die Stufen „von“ und „bis“ der
 * Länge (Nummern aus LAENGEN in config.js), dann die Bitmaske der Arten des Nahverkehrs (NAHVERKEHR).
 * Jeder gültige Code gehört zu genau einer Runde und umgekehrt.
 */
import { STANDARD, LAENGEN, NAHVERKEHR } from "./config.js";
import { gueltigerBereich, wirksameFilter } from "./laenge.js";

const ZEICHEN = "abcdefghjkmnpqrstuvwxyz23456789"; // ohne i, l, o, 0, 1 (verwechselbar)
const KOPF = 3, ZUFALL = 6;
export const MIN_FRAGEN = 5, MAX_FRAGEN = 30;
// Bit je Fragetyp. Reihenfolge nie ändern (sonst ändern sich alte Links), neue Typen nur anhängen.
const TYP_BITS = ["ortsteil", "strasse", "linie", "haltestelle", "bahnhof", "gewaesser", "gruen", "kleingarten", "kultur"];
const FILTER = ["strasse", "gewaesser"]; // Typen mit Längenfilter; Reihenfolge nie ändern
const ARTEN = Object.keys(NAHVERKEHR), ALLE_ARTEN = (1 << ARTEN.length) - 1;
const ENDE = 2 * FILTER.length + 1; // Zeichen für die Einschränkungen
const BITS = 10; // Platz für bis zu 10 Fragetypen

export function standardRunde() {
  return { fragen: STANDARD.fragen, typen: { ...STANDARD.typen } };
}

/** Heutiges Datum (Ortszeit) als JJJJ-MM-TT. */
export function heute(datum = new Date()) {
  const zwei = (n) => String(n).padStart(2, "0");
  return `${datum.getFullYear()}-${zwei(datum.getMonth() + 1)}-${zwei(datum.getDate())}`;
}

export function tagesrunde(tag = heute()) {
  return { code: `tag-${tag}`, tag, opt: standardRunde() };
}

/** "10. Dezember" (mit Jahr, wenn es nicht das aktuelle ist). */
export function tagText(tag) {
  const [j, m, t] = tag.split("-").map(Number);
  const mitJahr = j !== new Date().getFullYear();
  return new Date(j, m - 1, t).toLocaleDateString("de-DE", { day: "numeric", month: "long", ...(mitJahr && { year: "numeric" }) });
}

/** Neuer Code für eine Runde mit diesen Einstellungen. */
export function neuerCode(opt) {
  const maske = TYP_BITS.reduce((m, t, i) => (opt.typen[t] ? m | (1 << i) : m), 0);
  let zahl = (opt.fragen - MIN_FRAGEN) * (1 << BITS) + maske;
  let kopf = "";
  for (let i = 0; i < KOPF; i++, zahl = Math.floor(zahl / ZEICHEN.length)) kopf = ZEICHEN[zahl % ZEICHEN.length] + kopf;
  const zufall = crypto.getRandomValues(new Uint32Array(ZUFALL));
  const { laengen, nahverkehr } = einschraenkungen(opt);
  const ende = laengen || nahverkehr ? [
    ...FILTER.flatMap((t) => laengen?.[t] || [0, LAENGEN[t].length - 1]),
    nahverkehr ? ARTEN.reduce((m, a, i) => (nahverkehr[a] ? m | (1 << i) : m), 0) : ALLE_ARTEN,
  ] : [];
  return kopf + Array.from(zufall, (z) => ZEICHEN[z % ZEICHEN.length]).join("") + ende.map((n) => ZEICHEN[n]).join("");
}

/** Was an der Auswahl wirklich einschränkt: → { laengen?, nahverkehr? } (abgewählte Fragetypen zählen nicht) */
export function einschraenkungen(opt) {
  const laengen = wirksameFilter(opt);
  const teilweise = opt.typen.linie && opt.nahverkehr && ARTEN.some((a) => opt.nahverkehr[a]) && !ARTEN.every((a) => opt.nahverkehr[a]);
  return { ...(laengen && { laengen }), ...(teilweise && { nahverkehr: { ...opt.nahverkehr } }) };
}

/** Einschränkungen aus dem Ende eines Codes (wie einschraenkungen) oder null, wenn ungültig. */
function filterAus(ende, typen) {
  if (!ende) return {};
  const laengen = {};
  for (const [i, t] of FILTER.entries()) {
    laengen[t] = [ZEICHEN.indexOf(ende[2 * i]), ZEICHEN.indexOf(ende[2 * i + 1])];
    if (!gueltigerBereich(t, laengen[t])) return null;
  }
  const maske = ZEICHEN.indexOf(ende[2 * FILTER.length]);
  if (maske < 1 || maske > ALLE_ARTEN) return null;
  const nahverkehr = Object.fromEntries(ARTEN.map((a, i) => [a, !!(maske & (1 << i))]));
  const filter = einschraenkungen({ typen, laengen, nahverkehr });
  return Object.keys(filter).length ? filter : null;
}

/** Liest die Einstellungen aus einem Code: → { fragen, typen, laengen?, nahverkehr? } oder null, wenn ungültig. */
export function einstellungenAus(code) {
  const kurz = KOPF + ZUFALL;
  if ((code.length !== kurz && code.length !== kurz + ENDE) || [...code].some((z) => !ZEICHEN.includes(z))) return null;
  let zahl = 0;
  for (const z of code.slice(0, KOPF)) zahl = zahl * ZEICHEN.length + ZEICHEN.indexOf(z);
  const maske = zahl % (1 << BITS);
  const fragen = MIN_FRAGEN + Math.floor(zahl / (1 << BITS));
  if (fragen > MAX_FRAGEN || maske === 0 || maske >= 1 << TYP_BITS.length) return null;
  const typen = Object.fromEntries(Object.keys(STANDARD.typen).map((t) => [t, false]));
  TYP_BITS.forEach((t, i) => { typen[t] = !!(maske & (1 << i)); });
  const filter = filterAus(code.slice(kurz), typen);
  return filter && { fragen, typen, ...filter };
}

/** Ist `tag` ein echtes Datum JJJJ-MM-TT? */
function gueltigerTag(tag) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tag)) return false;
  const [j, m, t] = tag.split("-").map(Number);
  const d = new Date(j, m - 1, t);
  return d.getFullYear() === j && d.getMonth() === m - 1 && d.getDate() === t;
}

/** Liest eine Runde aus der Adresse: → { code, opt, tag? } oder null. */
export function rundeAusLink(suche) {
  const p = new URLSearchParams(suche);
  const tag = p.get("tag");
  if (tag) return gueltigerTag(tag) ? tagesrunde(tag) : null;
  return rundeAusCode(p.get("runde") || "");
}

/** Runde zu einem Code (auch "tag-JJJJ-MM-TT" der Tagesrunde): → { code, opt, tag? } oder null. */
export function rundeAusCode(code) {
  if (typeof code !== "string") return null;
  if (code.startsWith("tag-")) return gueltigerTag(code.slice(4)) ? tagesrunde(code.slice(4)) : null;
  const opt = einstellungenAus(code);
  return opt ? { code, opt } : null;
}

/** Suchteil der Adresse für eine Runde, z. B. "?runde=bmkq3f9a2x". */
export function linkSuche({ code, tag }) {
  return tag ? `?tag=${tag}` : `?runde=${code}`;
}
