import { ARTEN, ART_UNBEKANNT, FRAGETYPEN } from "./config.js";

const art = (name) => ARTEN[name] || ART_UNBEKANNT;

/** Fragetyp (Schlüssel aus FRAGETYPEN), zu dem eine Ort-Kategorie gehört. */
export function fragetypDerKategorie(kategorie) {
  return art(kategorie).fragetyp || "kultur";
}

/** Kartenebene (Schlüssel aus STANDARD), auf der ein Ort dieser Kategorie liegt. */
export function ebeneDerKategorie(kategorie) {
  const schluessel = fragetypDerKategorie(kategorie);
  return FRAGETYPEN.find((t) => t.schluessel === schluessel)?.ebene;
}

/**
 * „Wo liegt der Park „Rosental“?“, aber „Wo liegt der Clara-Zetkin-Park?“, wenn der Begriff
 * schon im Namen steckt. `ohneAnfuehrung` für Liniennummern: „Wo fährt die Straßenbahn 12?“
 */
export function fragetext(artName, name, ohneAnfuehrung = false) {
  const { frage: praefix, immerAnfuehrung } = art(artName);
  if (ohneAnfuehrung) return `${praefix} ${name}?`;
  if (immerAnfuehrung) return `${praefix} „${name}“?`;
  const i = praefix.lastIndexOf(" ");
  const begriff = praefix.slice(i + 1).replace(/[-]/g, "\\-");
  const imNamen = new RegExp(`${begriff}(?=$|[\\s,(])`, "i").test(name);
  if (imNamen && !/^(der|die|das) /i.test(name)) {
    const vorne = praefix.slice(0, i);
    // nach "das" schwach gebeugt: „Sächsisches Psychiatriemuseum“ → „das Sächsische …“
    const gebeugt = vorne.endsWith(" das") ? name.replace(/^(\p{Lu}\p{Ll}+e)s /u, "$1 ") : name;
    return `${vorne} ${gebeugt}?`;
  }
  return `${praefix} „${name}“?`;
}
