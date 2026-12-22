import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Speicher } from "../server/speicher.mjs";
import { spielServer } from "../server/app.mjs";
import { frageSchluessel, frageAusSchluessel, frageFuer } from "../web/js/spiel.js";
import { nameBereinigen, spielerDarstellen, rangliste, spielerStatus, satz, GESCHLOSSEN_MS } from "../web/js/spieler.js";
import { rundeAusCode } from "../web/js/link.js";

// Kleine Testdaten: 40 Orte (Parks und Museen) auf einer Diagonale
function testDaten(verschiebung = 0) {
  const orte = Array.from({ length: 40 }, (_, i) => ({
    id: `o${i}`, name: `Ort ${i}`, kategorie: i % 2 ? "Park" : "Museum", schwierigkeit: 1 + (i % 3),
    geomtyp: "punkt", geom: [[i * 100 + verschiebung, i * 100]], x: i * 100 + verschiebung, y: i * 100, radius_m: 50,
  }));
  return {
    meta: { rahmen: [-5000, -5000, 9000, 9000], datenstand: "test" },
    orte, ortsteile: [], strassen: [], haltestellen: [], linien: [],
  };
}

let verzeichnis, speicher, server, basis;
before(async () => {
  verzeichnis = mkdtempSync(join(tmpdir(), "leipzig-spiel-"));
  speicher = new Speicher(join(verzeichnis, "test.db"));
  server = spielServer({ daten: testDaten(), speicher, web: fileURLToPath(new URL("../web", import.meta.url)), gnadenfrist: 150 });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  basis = `http://127.0.0.1:${server.address().port}/`;
});
after(() => {
  server.liveBeenden();
  server.close();
  speicher.schliessen();
  rmSync(verzeichnis, { recursive: true, force: true });
});

/** Ein Gerät mit eigenem Cookie (noch ohne Spieler). */
function geraet() {
  let cookie = "";
  const anfrage = async (methode, pfad, daten) => {
    const r = await fetch(basis + pfad, {
      method: methode,
      headers: { cookie, ...(daten && { "Content-Type": "application/json" }) },
      body: daten && JSON.stringify(daten),
    });
    const neu = r.headers.get("set-cookie");
    if (neu) cookie = neu.split(";")[0];
    return { status: r.status, daten: await r.json().catch(() => null) };
  };
  return { anfrage, cookie: () => cookie };
}

/** Ein neuer Spieler auf eigenem Gerät. */
async function spieler(name) {
  const g = geraet();
  const { daten } = await g.anfrage("PUT", "api/ich", { name });
  return { ...g, id: daten.ich.id };
}

const ort = (schluessel) => testDaten().orte.find((o) => `ort:${o.id}` === schluessel);

test("Stabile Schlüssel: Frage → Schlüssel → dieselbe Frage", () => {
  const daten = testDaten();
  const f = frageFuer("ort", daten.orte[3]);
  assert.equal(frageSchluessel(f), "ort:o3");
  assert.equal(frageAusSchluessel(daten, "ort:o3").el, daten.orte[3]);
  assert.equal(frageAusSchluessel(daten, "ort:gibtsnicht"), null);
  assert.equal(frageSchluessel(frageFuer("linie", { art: "tram", ref: "11" })), "linie:tram:11");
  assert.equal(frageSchluessel(frageFuer("strasse", { id: 17, name: "Brühl" })), "strasse:Brühl");
});

test("Namen werden bereinigt und begrenzt", () => {
  assert.equal(nameBereinigen("  Anna   Lena \n"), "Anna Lena");
  assert.equal(nameBereinigen("Bob​"), "Bob");
  assert.equal(nameBereinigen("   "), null);
  assert.equal(nameBereinigen("x".repeat(25)), null);
  assert.equal(nameBereinigen("🙂".repeat(24)), "🙂".repeat(24));
});

test("Gleiche Namen werden unterscheidbar, Plätze bei Gleichstand geteilt", () => {
  const d = spielerDarstellen([{ name: "Max" }, { name: "max" }, { name: "Eva" }]);
  assert.deepEqual(d.map((s) => s.anzeige), ["Max", "max (2)", "Eva"]);
  assert.notEqual(d[0].farbe, d[1].farbe);
  const r = rangliste([
    { id: "a", punkte: 300, beantwortet: 3, beitritt: 1 },
    { id: "b", punkte: 500, beantwortet: 5, beitritt: 2 },
    { id: "c", punkte: 300, beantwortet: 5, beitritt: 3 },
  ]);
  assert.deepEqual(r.map((s) => [s.id, s.platz]), [["b", 1], ["c", 2], ["a", 2]]);
});

test("Ohne Namen keine Runde, ungültige Namen werden abgelehnt", async () => {
  assert.equal((await fetch(basis + "api/runden/tag-2026-12-01", { method: "POST" })).status, 401);
  const r = await fetch(basis + "api/ich", { method: "PUT", headers: { "Content-Type": "application/json" }, body: '{"name":"   "}' });
  assert.equal(r.status, 400);
  assert.deepEqual(await (await fetch(basis + "api/ich")).json(), { ich: null });
});

test("Antworten anderer sieht man erst nach der eigenen Antwort; die erste Antwort zählt", async () => {
  const anna = await spieler("Anna");
  const ben = await spieler("Ben");
  const code = "tag-2026-12-02";
  const a = await anna.anfrage("POST", `api/runden/${code}`);
  assert.equal(a.status, 200);
  assert.equal(a.daten.fragen.length, 10);
  const b = await ben.anfrage("POST", `api/runden/${code}`);
  assert.deepEqual(b.daten.fragen, a.daten.fragen, "alle bekommen dieselben Fragen");

  // Anna trifft Frage 0 genau
  const ziel = ort(a.daten.fragen[0]);
  const treffer = await anna.anfrage("POST", `api/runden/${code}/antworten`, { nr: 0, x: ziel.x, y: ziel.y, massstab: 0.5 });
  assert.equal(treffer.daten.antwort.punkte, 100);
  assert.equal(treffer.daten.neu, true);

  // Ben sieht Annas Fortschritt, aber nicht ihre Antwort
  let stand = (await ben.anfrage("GET", `api/runden/${code}/stand`)).daten;
  assert.equal(stand.spieler.find((s) => s.id === anna.id).beantwortet, 1);
  assert.equal(stand.antworten.length, 0);

  // Nach seiner eigenen Antwort schon
  await ben.anfrage("POST", `api/runden/${code}/antworten`, { nr: 0, x: ziel.x + 3000, y: ziel.y, massstab: 0.5 });
  stand = (await ben.anfrage("GET", `api/runden/${code}/stand`)).daten;
  assert.deepEqual(stand.antworten.map((x) => x.spieler).sort(), [anna.id, ben.id].sort());

  // Ein zweiter Versuch ändert nichts
  const nochmal = await anna.anfrage("POST", `api/runden/${code}/antworten`, { nr: 0, x: 8000, y: 8000, massstab: 0.5 });
  assert.equal(nochmal.daten.neu, false);
  assert.equal(nochmal.daten.antwort.punkte, 100);
});

test("Der Server rechnet die Punkte selbst und prüft die Eingaben", async () => {
  const eva = await spieler("Eva");
  const code = "tag-2026-12-03";
  const { daten } = await eva.anfrage("POST", `api/runden/${code}`);
  const ziel = ort(daten.fragen[1]);
  // Riesiger Maßstab wird begrenzt, die Toleranz damit nicht beliebig groß
  const r = await eva.anfrage("POST", `api/runden/${code}/antworten`, { nr: 1, x: ziel.x + 2000, y: ziel.y, massstab: 1e-9 });
  assert.ok(r.daten.antwort.punkte < 100);
  for (const falsch of [{ nr: 99, x: 0, y: 0, massstab: 1 }, { nr: 2, x: "a", y: 0, massstab: 1 }, { nr: 2, x: 1e9, y: 0, massstab: 1 }]) {
    assert.equal((await eva.anfrage("POST", `api/runden/${code}/antworten`, falsch)).status, 400);
  }
  assert.equal((await eva.anfrage("POST", "api/runden/gibtsnicht")).status, 404);
  assert.equal((await eva.anfrage("POST", "api/runden/tag-2999-01-01")).status, 404, "Tagesrunden aus der Zukunft gibt es nicht");
});

test("Eine Runde bleibt gleich, auch wenn sich die Daten ändern", async () => {
  const code = "tag-2026-12-04";
  const vorher = speicher.runde(code)?.fragen;
  const felix = await spieler("Felix");
  const erste = (await felix.anfrage("POST", `api/runden/${code}`)).daten.fragen;
  assert.equal(vorher, undefined);
  // Zweiter Server mit anderen Daten (gleiche IDs, andere Lage), gleiche Datenbank
  const andere = spielServer({ daten: testDaten(50), speicher, web: "." });
  await new Promise((ok) => andere.listen(0, "127.0.0.1", ok));
  const r = await fetch(`http://127.0.0.1:${andere.address().port}/api/runden/${code}`, { method: "POST", headers: { cookie: felix.cookie() } });
  assert.deepEqual((await r.json()).fragen, erste);
  andere.liveBeenden();
  andere.close();
});

/** Live-Verbindung: → { naechsterStand(), schliessen() } */
async function liveVerbinden(cookie, code, zuschauen = false) {
  const steuerung = new AbortController();
  const r = await fetch(basis + `api/runden/${code}/live${zuschauen ? "?zuschauen=1" : ""}`, { headers: { cookie }, signal: steuerung.signal });
  assert.equal(r.status, 200);
  const leser = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let puffer = "";
  return {
    async naechsterStand() {
      for (;;) {
        const m = puffer.match(/event: stand\ndata: (.*)\n\n/);
        if (m) {
          puffer = puffer.slice(m.index + m[0].length);
          return JSON.parse(m[1]);
        }
        puffer += (await leser.read()).value;
      }
    },
    schliessen: () => steuerung.abort(),
  };
}

test("Statustexte der Mitspieler", () => {
  const jetzt = 1_000_000;
  const s = (x) => spielerStatus({ beantwortet: 3, anwesend: false, verlassen: null, ...x }, 10, jetzt);
  assert.equal(s({ anwesend: true }), "denkt");
  assert.equal(s({ anwesend: true, beantwortet: 10 }), "schaut");
  assert.equal(s({ verlassen: jetzt - 1000 }), "geschlossen");
  assert.equal(s({ verlassen: jetzt - GESCHLOSSEN_MS - 1 }), "pausiert");
  assert.equal(s({ beantwortet: 10 }), "fertig");
  assert.equal(satz(["Ben"], "denkt"), "Ben denkt gerade nach");
  assert.equal(satz(["Anna", "Ben", "Carla"], "gespielt"), "Anna, Ben und Carla haben schon gespielt");
  assert.equal(satz(["A", "B", "C", "D", "E"], "spielt"), "A, B, C und 2 weitere spielen gerade");
  assert.equal(satz([], "spielt"), "");
});

test("Anwesenheit: kommen, gehen (nach der Gnadenfrist) und Zuschauen zählt nicht", async () => {
  const code = "tag-2026-12-07";
  const anna = await spieler("Anna A");
  const ben = await spieler("Ben A");
  const gabi = await spieler("Gabi A");
  // Die Startseite schaut zu, bevor die Runde überhaupt jemand geöffnet hat
  const start = await liveVerbinden(gabi.cookie(), code, true);
  assert.deepEqual((await start.naechsterStand()).spieler, []);
  await anna.anfrage("POST", `api/runden/${code}`);
  assert.equal((await start.naechsterStand()).spieler.length, 1, "Zuschauer erfährt vom Beitritt");

  await ben.anfrage("POST", `api/runden/${code}`);
  const annaLive = await liveVerbinden(anna.cookie(), code);
  const status = (stand, wer) => stand.spieler.find((s) => s.id === wer.id);
  let st = await annaLive.naechsterStand();
  assert.equal(status(st, anna).anwesend, true);
  assert.equal(status(st, ben).anwesend, false);

  const benLive = await liveVerbinden(ben.cookie(), code);
  st = await annaLive.naechsterStand();
  assert.equal(status(st, ben).anwesend, true, "Anna sieht, dass Ben kommt");

  benLive.schliessen();
  st = await annaLive.naechsterStand();
  assert.equal(status(st, ben).anwesend, false, "nach der Gnadenfrist ist Ben weg");
  assert.ok(status(st, ben).verlassen > 0);
  assert.equal(status(st, gabi), undefined, "wer nur zuschaut, spielt nicht mit");
  annaLive.schliessen();
  start.schliessen();
});

test("Live: Wer die Runde offen hat, bekommt neue Antworten sofort", async () => {
  const code = "tag-2026-12-05";
  const anna = await spieler("Anna L");
  const ben = await spieler("Ben L");
  const { daten } = await anna.anfrage("POST", `api/runden/${code}`);
  await ben.anfrage("POST", `api/runden/${code}`);
  const ziel = ort(daten.fragen[0]);
  await anna.anfrage("POST", `api/runden/${code}/antworten`, { nr: 0, x: ziel.x, y: ziel.y, massstab: 0.5 });

  const steuerung = new AbortController();
  const r = await fetch(basis + `api/runden/${code}/live`, { headers: { cookie: anna.cookie() }, signal: steuerung.signal });
  assert.match(r.headers.get("content-type"), /text\/event-stream/);
  const leser = r.body.pipeThrough(new TextDecoderStream()).getReader();
  const naechsterStand = async () => {
    let puffer = "";
    for (;;) {
      const { value } = await leser.read();
      puffer += value;
      const m = puffer.match(/event: stand\ndata: (.*)\n\n/);
      if (m) return JSON.parse(m[1]);
    }
  };
  assert.equal((await naechsterStand()).antworten.length, 1, "beim Verbinden: aktueller Stand");
  await ben.anfrage("POST", `api/runden/${code}/antworten`, { nr: 0, x: ziel.x + 500, y: ziel.y, massstab: 0.5 });
  const neu = await naechsterStand();
  assert.equal(neu.antworten.length, 2);
  assert.equal(neu.spieler.find((s) => s.id === ben.id).beantwortet, 1);
  steuerung.abort();
});

test("Meine Runden und statische Dateien", async () => {
  const gabi = await spieler("Gabi");
  await gabi.anfrage("POST", "api/runden/tag-2026-12-06");
  const { daten } = await gabi.anfrage("GET", "api/meine-runden");
  assert.deepEqual(daten.runden.map((r) => [r.code, r.beantwortet, r.fragen]), [["tag-2026-12-06", 0, 10]]);
  assert.ok(rundeAusCode(daten.runden[0].code));
  assert.equal(daten.runden[0].zuletzt, daten.runden[0].beitritt); // noch keine Antwort: Zeit des Beitritts

  const seite = await fetch(basis);
  assert.equal(seite.status, 200);
  assert.match(seite.headers.get("content-type"), /text\/html/);
  const etag = seite.headers.get("etag");
  assert.equal((await fetch(basis, { headers: { "If-None-Match": etag } })).status, 304);
  for (const pfad of ["../package.json", "%2e%2e/package.json", "..%2fpackage.json", "js/../../package.json"]) {
    assert.equal((await fetch(basis + pfad)).status, 404, pfad);
  }
});

test("Mit demselben Namen auf einem zweiten Gerät weiterspielen", async () => {
  const laptop = await spieler("Hanna");
  const code = "tag-2026-12-05";
  const { daten } = await laptop.anfrage("POST", `api/runden/${code}`);
  const ziel = ort(daten.fragen[0]);
  await laptop.anfrage("POST", `api/runden/${code}/antworten`, { nr: 0, x: ziel.x, y: ziel.y, massstab: 0.5 });

  // Handy, erster Besuch: der Name ist vergeben → Rückfrage mit dem, was Hanna schon gespielt hat
  const handy = geraet();
  const frage = await handy.anfrage("PUT", "api/ich", { name: "hanna" });
  assert.equal(frage.status, 409);
  assert.equal(frage.daten.vorhanden.name, "Hanna");
  assert.equal(frage.daten.vorhanden.runden, 1);
  assert.ok(frage.daten.vorhanden.zuletzt > 0);
  assert.equal(handy.cookie(), "", "ohne Bestätigung keine Sitzung");

  // „Ja, das bin ich“ → derselbe Spieler, derselbe Stand
  const ja = await handy.anfrage("PUT", "api/ich", { name: "hanna", uebernehmen: true });
  assert.equal(ja.daten.ich.id, laptop.id);
  assert.equal(ja.daten.ich.name, "Hanna");
  const stand = (await handy.anfrage("POST", `api/runden/${code}`)).daten.stand;
  assert.equal(stand.antworten.filter((a) => a.spieler === laptop.id).length, 1);
  await handy.anfrage("POST", `api/runden/${code}/antworten`, { nr: 1, x: 0, y: 0, massstab: 0.5 });

  // Beide Geräte bleiben angemeldet und sehen dasselbe
  const amLaptop = (await laptop.anfrage("GET", `api/runden/${code}/stand`)).daten;
  assert.equal(amLaptop.spieler.find((s) => s.id === laptop.id).beantwortet, 2);
  assert.equal((await laptop.anfrage("GET", "api/ich")).daten.ich.id, laptop.id);
});

test("Namen sind eindeutig; Umbenennen und Spieler wechseln", async () => {
  const ida = await spieler("Ida");
  const jan = await spieler("Jan");
  // Groß-/Kleinschreibung der eigenen Namens ändern ist Umbenennen
  assert.equal((await ida.anfrage("PUT", "api/ich", { name: "IDA" })).daten.ich.id, ida.id);
  // Neuer, freier Name: Umbenennen
  assert.equal((await jan.anfrage("PUT", "api/ich", { name: "Jan K" })).daten.ich.id, jan.id);
  // Name von jemand anderem: Rückfrage, mit uebernehmen der Wechsel
  assert.equal((await jan.anfrage("PUT", "api/ich", { name: "ida" })).status, 409);
  const wechsel = await jan.anfrage("PUT", "api/ich", { name: "ida", uebernehmen: true });
  assert.equal(wechsel.daten.ich.id, ida.id);
  assert.equal((await jan.anfrage("GET", "api/ich")).daten.ich.id, ida.id);
  // Jan gibt es weiterhin, sein Name ist nicht frei
  assert.equal((await geraet().anfrage("PUT", "api/ich", { name: "jan k" })).status, 409);
});

test("Alte Datenbank (ein Token je Spieler, doppelte Namen) wird übernommen", () => {
  const pfad = join(verzeichnis, "alt.db");
  const alt = new DatabaseSync(pfad);
  alt.exec(`CREATE TABLE spieler (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
              erstellt INTEGER NOT NULL, gesehen INTEGER NOT NULL);
            CREATE TABLE runden (code TEXT PRIMARY KEY, fragen TEXT NOT NULL, datenstand TEXT, erstellt INTEGER NOT NULL);
            CREATE TABLE teilnahmen (runde TEXT NOT NULL REFERENCES runden(code), spieler TEXT NOT NULL REFERENCES spieler(id),
              beitritt INTEGER NOT NULL, PRIMARY KEY (runde, spieler));
            INSERT INTO spieler VALUES ('a', 'ha', 'Max', 1, 1), ('b', 'hb', 'max', 2, 2), ('c', 'hc', 'Lea', 3, 3);
            INSERT INTO runden VALUES ('tag-2026-12-01', '[]', NULL, 1);
            INSERT INTO teilnahmen VALUES ('tag-2026-12-01', 'b', 5);`);
  alt.close();

  const s = new Speicher(pfad);
  assert.deepEqual(s.spielerMitToken("ha"), { id: "a", name: "Max" });
  assert.deepEqual(s.spielerMitToken("hb"), { id: "b", name: "max (2)" });
  assert.equal(s.spielerMitName("LEA").id, "c");
  assert.deepEqual(s.teilnehmer("tag-2026-12-01").map((t) => t.name), ["max (2)"]);
  assert.equal(s.db.prepare("PRAGMA foreign_key_check").all().length, 0);
  s.schliessen();
  // Zweites Öffnen: nichts mehr zu tun
  const nochmal = new Speicher(pfad);
  assert.equal(nochmal.spielerMitName("max (2)").id, "b");
  nochmal.schliessen();
});

test("Verlauf: ohne Angabe die letzten 20 Runden, mit alle=1 sämtliche samt Platz", async () => {
  const vera = await spieler("Vera");
  const max = await spieler("Max V");
  const codes = Array.from({ length: 25 }, (_, i) => `tag-2025-03-${String(i + 1).padStart(2, "0")}`);
  for (const code of codes) await vera.anfrage("POST", `api/runden/${code}`);
  const { fragen } = (await max.anfrage("POST", `api/runden/${codes[0]}`)).daten;
  const ziel = ort(fragen[0]);
  await max.anfrage("POST", `api/runden/${codes[0]}/antworten`, { nr: 0, x: ziel.x, y: ziel.y, massstab: 0.5 });
  await vera.anfrage("POST", `api/runden/${codes[0]}/antworten`, { nr: 0, x: ziel.x + 2000, y: ziel.y, massstab: 0.5 });

  assert.equal((await vera.anfrage("GET", "api/meine-runden")).daten.runden.length, 20);
  const { runden } = (await vera.anfrage("GET", "api/meine-runden?alle=1")).daten;
  assert.equal(runden.length, 25);
  const erste = runden.find((r) => r.code === codes[0]);
  assert.deepEqual([erste.platz, erste.spieler, erste.beantwortet, erste.fragen], [2, 2, 1, 10]);
  assert.equal((await max.anfrage("GET", "api/meine-runden?alle=1")).daten.runden[0].platz, 1);
});

test("Textdateien werden komprimiert ausgeliefert", async () => {
  const laden = (art) => fetch(`${basis}js/spiel.js`, { headers: { "Accept-Encoding": art } });
  const roh = await laden("identity");
  assert.equal(roh.headers.get("content-encoding"), null);
  const text = await roh.text();
  for (const art of ["br", "gzip"]) {
    const r = await laden(art);
    assert.equal(r.headers.get("content-encoding"), art);
    assert.equal(await r.text(), text);
  }
});
