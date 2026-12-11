/*
 * Spieler: Namen prüfen (Browser und Server) und Spieler einer Runde unterscheidbar darstellen.
 */

export const NAME_MAX = 24;

/** Bereinigter Name (Leerraum zusammengefasst, Steuerzeichen entfernt) oder null, wenn ungültig. */
export function nameBereinigen(name) {
  const n = String(name ?? "")
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return n && [...n].length <= NAME_MAX ? n : null;
}

// Farben der Mitspieler. Bewusst ohne Grün, Ocker und Rot (Treffer, knapp, daneben),
// ohne das Pink der Lösung und das Blau des eigenen Tipps.
export const SPIELERFARBEN = ["#7048e8", "#0c8599", "#e8590c", "#1971c2", "#5c940d", "#9c36b5", "#a0522d", "#495057"];

/** Anfangsbuchstabe für die Markierung auf der Karte. */
export function kuerzel(name) {
  return ([...(name || "?")][0] || "?").toLocaleUpperCase("de-DE");
}

/**
 * Ergänzt die Spieler einer Runde (in Beitrittsreihenfolge) um Farbe und eindeutigen Anzeigenamen:
 * Die Farbe hängt von der Beitrittsreihenfolge ab und ist damit für alle Mitspieler gleich;
 * gleiche Namen werden durchnummeriert ("Max", "Max (2)").
 */
export function spielerDarstellen(spieler) {
  const gezaehlt = new Map();
  return spieler.map((s, i) => {
    const schluessel = s.name.toLocaleLowerCase("de-DE");
    const n = (gezaehlt.get(schluessel) || 0) + 1;
    gezaehlt.set(schluessel, n);
    const anzeige = n > 1 ? `${s.name} (${n})` : s.name;
    return { ...s, anzeige, farbe: SPIELERFARBEN[i % SPIELERFARBEN.length], kuerzel: kuerzel(s.name) };
  });
}

/**
 * Plätze nach Punkten (bei Gleichstand gleicher Platz). Wer weniger Fragen beantwortet hat,
 * steht bei gleichen Punkten hinten. → neue, sortierte Liste mit `platz`.
 */
export function rangliste(spieler) {
  const sortiert = [...spieler].sort((a, b) => b.punkte - a.punkte || b.beantwortet - a.beantwortet || a.beitritt - b.beitritt);
  let platz = 0, vorher = null;
  return sortiert.map((s, i) => {
    if (!vorher || s.punkte !== vorher.punkte) platz = i + 1;
    vorher = s;
    return { ...s, platz };
  });
}

// ----------------------------------------------------------------- Anwesenheit
/** So lange heißt es nach dem Schließen „hat das Spiel geschlossen“, danach zählt nur der Fortschritt. */
export const GESCHLOSSEN_MS = 15 * 60_000;

/**
 * Was macht ein Mitspieler gerade? (`anzahl` = Fragen der Runde)
 *   denkt       – hat die Runde offen und ist noch nicht fertig
 *   schaut      – hat die Runde offen und ist fertig (Auswertung)
 *   geschlossen – hat sie vor Kurzem geschlossen, ohne fertig zu sein
 *   pausiert    – hat früher angefangen und nicht fertig gespielt
 *   fertig      – ist fertig und gerade nicht da
 */
export function spielerStatus(s, anzahl, jetzt = Date.now()) {
  const fertig = s.beantwortet >= anzahl;
  if (s.anwesend) return fertig ? "schaut" : "denkt";
  if (fertig) return "fertig";
  return s.verlassen && jetzt - s.verlassen < GESCHLOSSEN_MS ? "geschlossen" : "pausiert";
}

/** "A", "A und B", "A, B und C", "A, B, C und 2 weitere" */
export function namensliste(namen, max = 3) {
  if (namen.length > max + 1) return `${namen.slice(0, max).join(", ")} und ${namen.length - max} weitere`;
  return namen.length > 1 ? `${namen.slice(0, -1).join(", ")} und ${namen.at(-1)}` : namen[0] || "";
}

const SAETZE = {
  denkt: ["denkt gerade nach", "denken gerade nach"],
  schaut: ["schaut sich die Auswertung an", "schauen sich die Auswertung an"],
  geschlossen: ["hat das Spiel geschlossen", "haben das Spiel geschlossen"],
  spielt: ["spielt gerade", "spielen gerade"],
  gespielt: ["hat schon gespielt", "haben schon gespielt"],
  angefangen: ["hat schon angefangen", "haben schon angefangen"],
};

/** "Ben denkt gerade nach", "Anna und Ben haben schon gespielt" – oder "" ohne Namen. */
export function satz(namen, art) {
  if (!namen.length) return "";
  const [eins, mehrere] = SAETZE[art];
  return `${namensliste(namen)} ${namen.length === 1 ? eins : mehrere}`;
}

/** Vergleichsform eines Namens: „Felix“, „felix“ und „FELIX“ sind derselbe Name. */
export function nameSchluessel(name) {
  return nameBereinigen(name)?.toLocaleLowerCase("de-DE") ?? "";
}
