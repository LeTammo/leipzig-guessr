/*
 * Jede Runde hat einen Link: ?tag=JJJJ-MM-TT für die Tagesrunde (Standardwerte) oder ?runde=<code>.
 *
 * Der Code enthält die ganze Runde: 3 Zeichen für Fragenzahl und Fragetypen, dann 6 zufällige Zeichen.
 * Die ersten 3 Zeichen sind eine Zahl zur Basis 31: (fragen − 5) · 1024 + Bitmaske der Fragetypen.
 * Jeder gültige Code gehört zu genau einer Runde und umgekehrt.
 */
import { STANDARD } from "./config.js";

const ZEICHEN = "abcdefghjkmnpqrstuvwxyz23456789"; // ohne i, l, o, 0, 1 (verwechselbar)
const KOPF = 3, ZUFALL = 6;
export const MIN_FRAGEN = 5, MAX_FRAGEN = 30;
// Bit je Fragetyp. Reihenfolge nie ändern (sonst ändern sich alte Links), neue Typen nur anhängen.
const TYP_BITS = ["ortsteil", "strasse", "linie", "haltestelle", "bahnhof", "gewaesser", "gruen", "kleingarten", "kultur"];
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
  return kopf + Array.from(zufall, (z) => ZEICHEN[z % ZEICHEN.length]).join("");
}

/** Liest die Einstellungen aus einem Code: → { fragen, typen } oder null, wenn ungültig. */
export function einstellungenAus(code) {
  if (code.length !== KOPF + ZUFALL || [...code].some((z) => !ZEICHEN.includes(z))) return null;
  let zahl = 0;
  for (const z of code.slice(0, KOPF)) zahl = zahl * ZEICHEN.length + ZEICHEN.indexOf(z);
  const maske = zahl % (1 << BITS);
  const fragen = MIN_FRAGEN + Math.floor(zahl / (1 << BITS));
  if (fragen > MAX_FRAGEN || maske === 0 || maske >= 1 << TYP_BITS.length) return null;
  const typen = Object.fromEntries(Object.keys(STANDARD.typen).map((t) => [t, false]));
  TYP_BITS.forEach((t, i) => { typen[t] = !!(maske & (1 << i)); });
  return { fragen, typen };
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
