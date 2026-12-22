import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ARTEN, FRAGETYPEN, LAENGEN, STANDARD, PUNKTE } from "../web/js/config.js";
import { fragetext, fragetypDerKategorie, ebeneDerKategorie } from "../web/js/arten.js";
import { frageFuer, verteilung, auswerten, neueRunde, rundenVorschau, punkteRegel } from "../web/js/spiel.js";
import { rundeAusLink, linkSuche, tagesrunde, neuerCode, einstellungenAus } from "../web/js/link.js";
import { laengeVon, bereichText } from "../web/js/laenge.js";

test("Fragetext mit Begriff, außer er steht schon im Namen", () => {
  assert.equal(fragetext("Park", "Rosental"), "Wo liegt der Park „Rosental“?");
  assert.equal(fragetext("Park", "Clara-Zetkin-Park"), "Wo liegt der Clara-Zetkin-Park?");
  assert.equal(fragetext("Bahnhof", "Hauptbahnhof"), "Wo liegt der Hauptbahnhof?");
  assert.equal(fragetext("Museum", "Bach-Museum"), "Wo liegt das Bach-Museum?");
  assert.equal(fragetext("Museum", "Sächsisches Psychiatriemuseum"), "Wo liegt das Sächsische Psychiatriemuseum?");
  assert.equal(fragetext("Kino", "Passage Kinos"), "Wo liegt das Kino „Passage Kinos“?");
  assert.equal(fragetext("Wald", "Der Stempel"), "Wo liegt der Wald „Der Stempel“?");
  assert.equal(fragetext("Straße", "Straße des 18. Oktober"), "Wo verläuft die Straße „Straße des 18. Oktober“?");
  assert.equal(fragetext("Straße", "An der Hauptstraße"), "Wo verläuft die Straße „An der Hauptstraße“?");
  assert.equal(fragetext("Straße", "Karl-Liebknecht-Straße"), "Wo verläuft die Straße „Karl-Liebknecht-Straße“?");
  assert.equal(fragetext("Unbekannt", "Irgendwas"), "Wo liegt der Ort „Irgendwas“?");
});

test("Fragen je Typ", () => {
  assert.equal(frageFuer("linie", { art: "tram", ref: "12" }).text, "Wo fährt die Straßenbahn 12?");
  assert.equal(frageFuer("linie", { art: "bus", ref: "60" }).text, "Wo fährt der Bus 60?");
  assert.equal(frageFuer("strasse", { name: "Augustusplatz" }).text, "Wo liegt der Augustusplatz?");
  assert.equal(frageFuer("strasse", { name: "Brühl" }).text, "Wo verläuft die Straße „Brühl“?");
  assert.equal(frageFuer("ortsteil", { name: "Gohlis-Süd" }).text, "Wo liegt der Stadtteil „Gohlis-Süd“?");
  const sbahn = frageFuer("haltestelle", { name: "Leipzig Markt", anzeigename: "Markt", sbahn: true });
  assert.equal(sbahn.text, "Wo liegt der S-Bahnhof „Markt“?");
});

test("Kategorien verweisen auf vorhandene Fragetypen und Kartenebenen", () => {
  const schluessel = new Set(FRAGETYPEN.map((t) => t.schluessel));
  for (const [name, art] of Object.entries(ARTEN)) {
    if (art.fragetyp) assert.ok(schluessel.has(art.fragetyp), name);
  }
  for (const t of FRAGETYPEN) if (t.ebene) assert.ok(t.ebene in STANDARD, t.schluessel);
  assert.equal(fragetypDerKategorie("Flughafen"), "bahnhof");
  assert.equal(ebeneDerKategorie("See"), "gewaesser");
  assert.equal(ebeneDerKategorie("Museum"), "orte");
});

test("Jede Kategorie aus content/orte.json hat einen Fragetext", () => {
  const { orte } = JSON.parse(readFileSync(new URL("../content/orte.json", import.meta.url), "utf8"));
  // dazu die Kategorien, die tools/build_data.py automatisch vergibt
  const kategorien = new Set([...orte.map((o) => o.kategorie), "Fluss", "Bach", "Wald", "Kleingarten",
    "Kino", "Theater", "Museum", "Kultur"]);
  for (const k of kategorien) assert.ok(k in ARTEN, k);
});

test("Verteilung ergibt genau die gewünschte Anzahl", () => {
  for (const n of [5, 13, 20, 30]) {
    const v = verteilung(["ortsteil", "strasse", "kultur", "gruen"], n);
    assert.equal(Object.values(v).reduce((a, b) => a + b, 0), n);
  }
  const v = verteilung(["ortsteil", "gruen"], 20); // Gewichte 4 : 1
  assert.deepEqual(v, { ortsteil: 16, gruen: 4 });
});

// Ein Quadrat von 1 km Seitenlänge um den Ursprung
const quadrat = [[-500, -500, 500, -500, 500, 500, -500, 500]];

test("Punkte: Treffer, knapp daneben, weit daneben", () => {
  const ortsteil = frageFuer("ortsteil", { name: "Test", geom: quadrat });
  assert.equal(auswerten(ortsteil, 0, 0, 1).punkte, PUNKTE.max);
  const knapp = auswerten(ortsteil, 600, 0, 1);
  assert.ok(knapp.punkte > 0 && knapp.punkte < PUNKTE.knapp);
  assert.equal(Math.round(knapp.abstand), 100);
  assert.equal(auswerten(ortsteil, 12000, 0, 1).punkte, 0);

  const ort = frageFuer("ort", { name: "Punkt", kategorie: "Kirche", geomtyp: "punkt", radius_m: 50, geom: [[0, 0]] });
  assert.equal(auswerten(ort, 40, 0, 1).punkte, PUNKTE.max);
  assert.ok(auswerten(ort, 200, 0, 1).punkte < PUNKTE.max);
});

test("Punkte fallen mit der Entfernung", () => {
  const strasse = frageFuer("strasse", { name: "Teststraße", geom: [[0, 0, 1000, 0]] });
  let vorher = Infinity;
  for (const d of [0, 100, 300, 800, 1500]) {
    const p = auswerten(strasse, 500, d, 1).punkte;
    assert.ok(p <= vorher, `${d} m`);
    vorher = p;
  }
});

test("Gleicher Abstand zählt bei langen Zielen strenger", () => {
  const strasse = frageFuer("strasse", { name: "Kurze Straße", geom: [[0, 0, 300, 0]] });
  const linie = frageFuer("linie", { art: "tram", ref: "1", geom: [[-10000, 0, 10000, 0]] });
  const halt = frageFuer("haltestelle", { name: "Halt", linien: [], punkte: [[0, 0]], geom: [[0, 0]] });
  const bei1km = (f) => auswerten(f, 0, 1000, 1).punkte;
  assert.ok(bei1km(strasse) > bei1km(linie) + 5, `${bei1km(strasse)} / ${bei1km(linie)}`);
  assert.ok(bei1km(halt) >= bei1km(strasse));
  assert.ok(auswerten(halt, 0, 500, 1).punkte >= 85, "500 m daneben ist noch gut");
  assert.ok(auswerten(halt, 0, 1000, 1).punkte >= 75, "1 km daneben ist noch ordentlich");
});

test("Haltestelle: Abzug, wenn der Klick an keiner dort haltenden Linie liegt", () => {
  const h = { name: "Halt", linien: ["Tram 1"], punkte: [[0, 0]], geom: [[0, 0]] };
  const frage = { ...frageFuer("haltestelle", h), linienEls: [{ geom: [[0, 0, 0, 3000]] }] };
  const anLinie = auswerten(frage, 0, 1000, 1).punkte;
  const nebenLinie = auswerten(frage, 1000, 0, 1).punkte;
  assert.equal(anLinie - nebenLinie, PUNKTE.abzugFalscheLinie);
});

test("Runde: richtige Anzahl, nur gewählte Typen, keine doppelten Namen", () => {
  const orte = Array.from({ length: 40 }, (_, i) => ({
    id: `o${i}`, name: `Ort ${i % 30}`, kategorie: i % 2 ? "Park" : "Museum", schwierigkeit: 1 + (i % 3),
    geomtyp: "punkt", geom: [[i, i]], x: i, y: i, radius_m: 50,
  }));
  const daten = { orte, ortsteile: [], strassen: [], haltestellen: [], linien: [] };
  const typen = Object.fromEntries(FRAGETYPEN.map((t) => [t.schluessel, t.schluessel === "gruen"]));
  const runde = neueRunde(daten, { fragen: 10, typen }, "abc");
  assert.equal(runde.length, 10);
  assert.ok(runde.every((f) => f.el.kategorie === "Park"));
  assert.equal(new Set(runde.map((f) => f.name)).size, runde.length);

  // gleicher Code → gleiche Runde, anderer Code → andere Runde
  const namen = (code) => neueRunde(daten, { fragen: 10, typen }, code).map((f) => f.name).join();
  assert.equal(namen("abc"), namen("abc"));
  assert.notEqual(namen("abc"), namen("xyz"));
});

test("Link: Tagesrunde mit Standardwerten", () => {
  const tag = tagesrunde("2026-12-10");
  assert.equal(linkSuche(tag), "?tag=2026-12-10");
  assert.deepEqual(rundeAusLink("?tag=2026-12-10"), tag);
  assert.equal(tag.opt.fragen, STANDARD.fragen);
  assert.equal(tag.opt.typen.kleingarten, false);
});

test("Link: Der Code enthält Fragenzahl und Fragetypen", () => {
  const typen = Object.fromEntries(FRAGETYPEN.map((t) => [t.schluessel, false]));
  for (const fragen of [5, 10, 30]) {
    for (const auswahl of [["ortsteil"], ["kultur"], ["strasse", "kleingarten"], FRAGETYPEN.map((t) => t.schluessel)]) {
      const opt = { fragen, typen: { ...typen, ...Object.fromEntries(auswahl.map((t) => [t, true])) } };
      const code = neuerCode(opt);
      assert.match(code, /^[a-z2-9]{9}$/);
      assert.deepEqual(einstellungenAus(code), opt);
      assert.deepEqual(rundeAusLink(linkSuche({ code, opt })), { code, opt });
    }
  }
  // gleiche Einstellungen, verschiedene Codes; anderer Inhalt → anderer Anfang
  const std = { fragen: 10, typen: STANDARD.typen };
  assert.notEqual(neuerCode(std), neuerCode(std));
  assert.equal(neuerCode(std).slice(0, 3), neuerCode(std).slice(0, 3));
  assert.notEqual(neuerCode(std).slice(0, 3), neuerCode({ ...std, fragen: 11 }).slice(0, 3));

  for (const falsch of ["", "?runde=k3f9a2", "?runde=aaaaaaaaa", "?runde=999999999", "?runde=ABCDEFGHJ", "?runde=<script>"]) {
    assert.equal(rundeAusLink(falsch), null, falsch);
  }
});

test("Länge: parallele Fahrbahnen zählen einmal, Seen nach Ausdehnung", () => {
  assert.equal(laengeVon({ geom: [[0, 0, 1000, 0]] }), 1000);
  const zweiFahrbahnen = laengeVon({ geom: [[0, 0, 1000, 0], [1000, 15, 0, 15]] });
  assert.ok(Math.abs(zweiFahrbahnen - 1000) < 30, String(zweiFahrbahnen));
  const verlaengert = laengeVon({ geom: [[0, 0, 1000, 0], [1000, 0, 1500, 0]] });
  assert.ok(Math.abs(verlaengert - 1500) < 30, String(verlaengert));
  assert.equal(laengeVon({ geomtyp: "flaeche", geom: [[0, 0, 300, 0, 300, 400, 0, 400]] }), 500);
});

test("Längenfilter: nur passende Straßen, Anzahl je Fragetyp, Link enthält ihn", () => {
  const strassen = Array.from({ length: 30 }, (_, i) => ({
    id: i, name: `Weg ${i}`, frage: true, schwierigkeit: 1 + (i % 3), geom: [[0, i * 500, (i + 1) * 100, i * 500]],
  }));
  const daten = { orte: [], ortsteile: [], strassen, haltestellen: [], linien: [] };
  const typen = Object.fromEntries(FRAGETYPEN.map((t) => [t.schluessel, t.schluessel === "strasse"]));
  const [von, bis] = [LAENGEN.strasse.indexOf(500), LAENGEN.strasse.indexOf(1000)];
  const opt = { fragen: 5, typen, laengen: { strasse: [von, bis] } };
  const code = neuerCode(opt);
  assert.match(code, /^[a-z2-9]{14}$/);
  assert.deepEqual(rundeAusLink(linkSuche({ code, opt })), { code, opt });
  const runde = neueRunde(daten, opt, code);
  assert.equal(runde.length, 5);
  assert.ok(runde.every((f) => laengeVon(f.el) >= 500 && laengeVon(f.el) <= 1000));

  const v = rundenVorschau(daten, { ...opt, fragen: 10 });
  assert.equal(v.verfuegbar.strasse, 6);
  assert.equal(v.gesamt, 6);
  assert.equal(rundenVorschau(daten, { fragen: 10, typen }).verfuegbar.strasse, 30);
  assert.equal(bereichText("strasse", [von, bis]), "500 m bis 1 km");

  // Voller Bereich oder abgewählter Typ: gewöhnlicher kurzer Code
  assert.equal(neuerCode({ ...opt, laengen: { strasse: [0, LAENGEN.strasse.length - 1] } }).length, 9);
  assert.equal(neuerCode({ ...opt, laengen: { gewaesser: [2, 5] } }).length, 9);
  // Von über Bis, kein echter Filter, falsche Länge
  for (const ende of ["baaah", "a7ash", "ab", "a7as"]) assert.equal(einstellungenAus(code.slice(0, 9) + ende), null, ende);
});

test("Stufen des Längenfilters passen in ein Zeichen und steigen an", () => {
  for (const stufen of Object.values(LAENGEN)) {
    assert.ok(stufen.length <= 31);
    assert.ok(stufen.every((m, i) => !i || m > stufen[i - 1]));
  }
});

test("Nahverkehr: nur gewählte Arten, Link enthält sie", () => {
  const linien = ["tram", "bus", "sbahn"].flatMap((art) => Array.from({ length: 6 }, (_, i) => (
    { id: `${art}${i}`, art, ref: `${art}${i}`, schwierigkeit: 1, geom: [[0, i, 1000, i]] })));
  const daten = { orte: [], ortsteile: [], strassen: [], haltestellen: [], linien };
  const typen = Object.fromEntries(FRAGETYPEN.map((t) => [t.schluessel, t.schluessel === "linie"]));
  const opt = { fragen: 5, typen, nahverkehr: { tram: true, bus: false, sbahn: false } };
  const code = neuerCode(opt);
  assert.deepEqual(einstellungenAus(code), opt);
  assert.ok(neueRunde(daten, opt, code).every((f) => f.el.art === "tram"));
  assert.equal(rundenVorschau(daten, opt).verfuegbar.linie, 6);
  assert.equal(neuerCode({ ...opt, nahverkehr: { tram: true, bus: true, sbahn: true } }).length, 9);
});

test("Punkteregel nennt Toleranz und Nullgrenze", () => {
  const strasse = frageFuer("strasse", { name: "Brühl", geom: [[0, 0, 300, 0]] });
  assert.match(punkteRegel(strasse), /^Bis 35 m gibt es 100 Punkte, ab ca\. \d+ km keine Punkte\.$/);
  assert.match(punkteRegel(frageFuer("ortsteil", { name: "Test", geom: quadrat })), /^Im Gebiet gibt es 100 Punkte, ab ca/);
});

test("Weit daneben: ab 4 km keine Punkte, keine Kleckerbeträge", () => {
  const strasse = frageFuer("strasse", { name: "Brühl", geom: [[0, 0, 300, 0]] });
  let vorher = 100;
  for (let m = 0; m <= 10000; m += 50) {
    const { punkte } = auswerten(strasse, 150, m, 1);
    assert.ok(punkte <= vorher, `${m} m: ${punkte} nach ${vorher}`);
    assert.ok(punkte === 0 || punkte >= 6, `${m} m: ${punkte}`);
    if (m >= 4000) assert.equal(punkte, 0);
    vorher = punkte;
  }
});
