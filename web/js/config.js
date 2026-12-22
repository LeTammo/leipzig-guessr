export const STARTTEXT = "Wie gut kennst du Leipzig?";

// typ: ortsteil | ort | strasse | haltestelle | linie. "quellen" setzt einen Fragetyp aus
// mehreren Teilen zusammen, "ebene" ist die zugehörige Kartenebene (Schlüssel aus STANDARD),
// "standard: false" ist anfangs abgewählt.
export const FRAGETYPEN = [
  { schluessel: "ortsteil", name: "Stadtteile", typ: "ortsteil" },
  { schluessel: "strasse", name: "Straßen", typ: "strasse" },
  { schluessel: "linie", name: "Nahverkehr", typ: "linie" },
  { schluessel: "haltestelle", name: "Haltestellen", typ: "haltestelle", sbahn: false },
  { schluessel: "bahnhof", name: "Bahnhöfe", ebene: "bahnhoefe", quellen: [
    { typ: "ort" },
    { typ: "haltestelle", sbahn: true },
  ] },
  { schluessel: "gewaesser", name: "Gewässer", typ: "ort", ebene: "gewaesser" },
  { schluessel: "gruen", name: "Grünflächen", typ: "ort", ebene: "gruen" },
  { schluessel: "kleingarten", name: "Kleingärten", typ: "ort", ebene: "kleingaerten", standard: false },
  { schluessel: "kultur", name: "Sehenswertes", typ: "ort", ebene: "orte" },
];

// Arten des Nahverkehrs (`art` der Linien), einzeln wählbar. Reihenfolge nie ändern (steckt in Rundenlinks).
export const NAHVERKEHR = { tram: "Tram", bus: "Bus", sbahn: "S-Bahn" };

// Stufen (Meter) für den Längenfilter der eigenen Runde. Rundenlinks speichern die Nummer der Stufe, deshalb
// bestehende Werte nie ändern oder verschieben (sonst ändern sich alte Links). Höchstens 31 Stufen je Typ.
export const LAENGEN = {
  strasse: [0, 100, 150, 200, 250, 300, 350, 400, 450, 500, 600, 700, 800, 900, 1000, 1200, 1400, 1600, 1800,
    2000, 2500, 3000, 3500, 4000, 4500, 5000, 6000, 7000, Infinity],
  gewaesser: [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 5000, 6000, 8000, 10000, 15000, 20000, 30000, Infinity],
};

// Fragetext je Art. Ort-Arten sind die Kategorien aus content/orte.json; "fragetyp" ordnet sie
// zu, ohne Angabe gehören sie zu "Sehenswertes". Steht der Begriff schon im Namen, entfällt er:
// „Wo liegt der Clara-Zetkin-Park?“ statt „Wo liegt der Park „Clara-Zetkin-Park“?“.
// "immerAnfuehrung": Name immer in Anführungszeichen – bei Straßen sonst z. B. „Wo verläuft die An der …?“
export const ARTEN = {
  Stadtteil: { frage: "Wo liegt der Stadtteil" },
  Straße: { frage: "Wo verläuft die Straße", immerAnfuehrung: true },
  Platz: { frage: "Wo liegt der Platz" },
  Haltestelle: { frage: "Wo liegt die Haltestelle" },
  "S-Bahnhof": { frage: "Wo liegt der S-Bahnhof" },
  Straßenbahn: { frage: "Wo fährt die Straßenbahn" },
  Bus: { frage: "Wo fährt der Bus" },
  "S-Bahn": { frage: "Wo fährt die S-Bahn" },

  Bahnhof: { frage: "Wo liegt der Bahnhof", fragetyp: "bahnhof" },
  Flughafen: { frage: "Wo liegt der Flughafen", fragetyp: "bahnhof" },
  Park: { frage: "Wo liegt der Park", fragetyp: "gruen" },
  Friedhof: { frage: "Wo liegt der Friedhof", fragetyp: "gruen" },
  Wald: { frage: "Wo liegt der Wald", fragetyp: "gruen" },
  Berg: { frage: "Wo liegt der Berg", fragetyp: "gruen" },
  Natur: { frage: "Wo liegt das Naturgebiet", fragetyp: "gruen" },
  See: { frage: "Wo liegt der See", fragetyp: "gewaesser" },
  Fluss: { frage: "Wo fließt der Fluss", fragetyp: "gewaesser" },
  Bach: { frage: "Wo fließt der Bach", fragetyp: "gewaesser" },
  Kanal: { frage: "Wo verläuft der Kanal", fragetyp: "gewaesser" },
  Hafen: { frage: "Wo liegt der Hafen", fragetyp: "gewaesser" },
  Kleingarten: { frage: "Wo liegt die Kleingartenanlage", fragetyp: "kleingarten" },
  Sehenswürdigkeit: { frage: "Wo liegt die Sehenswürdigkeit" },
  Kirche: { frage: "Wo liegt die Kirche" },
  Museum: { frage: "Wo liegt das Museum" },
  Theater: { frage: "Wo liegt das Theater" },
  Kino: { frage: "Wo liegt das Kino" },
  Kultur: { frage: "Wo liegt der Veranstaltungsort" },
  Bildung: { frage: "Wo liegt die Einrichtung" },
  Brücke: { frage: "Wo liegt die Brücke" },
  Einkaufen: { frage: "Wo liegt das Einkaufszentrum" },
  Freizeit: { frage: "Wo liegt das Ausflugsziel" },
  Sport: { frage: "Wo liegt die Sportstätte" },
  Wirtschaft: { frage: "Wo liegt das Werk" },
  Persönlich: { frage: "Wo liegt der Ort" },
};
export const ART_UNBEKANNT = { frage: "Wo liegt der Ort" };

// Aufbau einer Runde
export const RUNDE = {
  // Gewichte, nach denen die Fragen auf die ausgewählten Typen verteilt werden
  verteilung: {
    ortsteil: 4, strasse: 4, linie: 3, haltestelle: 2,
    kultur: 5, gruen: 1, gewaesser: 1, bahnhof: 2, kleingarten: 1,
  },
  // Anteile der Schwierigkeitsgrade (1 leicht, 2 mittel, 3 schwer)
  schwierigkeit: { 1: 0.4, 2: 0.35, 3: 0.25 },
  // Orte mit eigenem "text" kommen bevorzugt dran, höchstens so viele pro Runde
  persoenlicheOrteProRunde: 2,
};

// Volle Punktzahl, wenn der Abstand ≤ max(Meter, min(Pixel / Zoom, Meter × maxFaktor)):
// herausgezoomt etwas großzügiger, aber begrenzt. Orte nutzen ihr eigenes radius_m.
export const TOLERANZ = {
  pixel: 7,
  maxFaktor: 2.5,
  haltestelle_m: 120, // um jeden Bahnsteig
  sbahnhof_m: 70,     // enger, damit die Tram-Haltestelle nebenan nicht voll zählt
  strasse_m: 35,
  linie_m: 60,
  ortsteil_m: 0,      // Kulanz über die Fläche hinaus
};

// Außerhalb der Toleranz fallen die Punkte ab `knapp` und erreichen spätestens bei `nullAb_m` Metern 0.
// `kurve` > 1 lässt sie nah am Ziel langsamer fallen.
export const PUNKTE = {
  max: 100,
  knapp: 95,
  nullAb_m: 4000,     // ab diesem Abstand gibt es nichts mehr
  mindestens: 6,      // weniger lohnt nicht und zählt als 0
  haelfteBei_m: 2000, // Breite der Glockenkurve (gewichteter Abstand, siehe punkteFuer in spiel.js)
  kurve: 1.6,
  laengenGewicht: 0.3, // 0 = nur Abstand zählt, 1 = voll nach Zufallstrefferfläche gewichtet
  saettigung_km2: 60,
  // Haltestellen: Abzug, wenn der Klick nicht nah (linieNah_m) an einer dort haltenden Linie liegt
  abzugFalscheLinie: 10,
  linieNah_m: 80,
};

export const STANDARD = {
  // Kartenebenen
  ortsteilgrenzen: true,
  linien: true,
  haltestellen: true,
  bahnhoefe: true,
  gewaesser: true,
  gruen: true,
  kleingaerten: true,
  orte: false, // macht Orts-Fragen leichter
  planquadrate: false,
  leistung: "auto", // auto | voll | sparsam, siehe profil.js
  // Rundenwahl
  fragen: 10,
  typen: Object.fromEntries(FRAGETYPEN.map((t) => [t.schluessel, t.standard !== false])),
  nahverkehr: Object.fromEntries(Object.keys(NAHVERKEHR).map((a) => [a, true])),
  laengen: Object.fromEntries(Object.entries(LAENGEN).map(([t, stufen]) => [t, [0, stufen.length - 1]])),
};
