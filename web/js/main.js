import { STARTTEXT, PUNKTE, FRAGETYPEN, LAENGEN, NAHVERKEHR } from "./config.js";
import { ladeDaten } from "./daten.js";
import { Karte } from "./karte.js";
import { zufallsRunde, merkeRunde, auswerten, ortsteilBei, strasseBei, rundenVorschau, laengenGrenzen, punkteRegel } from "./spiel.js";
import { bereichText } from "./laenge.js";
import { rundeAusLink, rundeAusCode, linkSuche, tagesrunde, tagText, einschraenkungen } from "./link.js";
import { naechsterPunkt, abstandZuRahmen, punktInRingen, formatEntfernung } from "./geometrie.js";
import { ladeEinstellungen, speichere, verbindeFormular, ebenenOffen } from "./einstellungen.js";
import { verbinden } from "./verbindung.js";
import { nameBereinigen, spielerDarstellen, rangliste, spielerStatus, satz, namensliste } from "./spieler.js";

const $ = (id) => document.getElementById(id);
const zahl = (n) => n.toLocaleString("de-DE");
const element = (tag, klasse, text) => {
  const el = document.createElement(tag);
  if (klasse) el.className = klasse;
  if (text !== undefined) el.textContent = text;
  return el;
};

let daten, karte, verbindung;
const einst = ladeEinstellungen();
let runde = [];        // Fragen der Runde; jede kennt ihre Nummer `nr` in der gespeicherten Runde
let rundeInfo = null;  // { code, opt, tag? } – daraus entsteht der Link
// Runde aus der Adresse (geteilter Link oder Tagesrunde): startet ohne Startseite direkt nach dem Laden
const ausLink = rundeAusLink(location.search);
const linkUngueltig = !ausLink && /[?&](runde|tag)=/.test(location.search);
if (ausLink) {
  document.body.classList.remove("blatt-offen");
  $("kopf").hidden = false;
}
/** Ladefortschritt bzw. Fehler – auf der Startseite oder bei direktem Start im Fragekopf. */
function ladeText(text, fehler = false) {
  // Aus einem Rundenlink steht der Ladestand in der Frage – die Startseite bleibt dann leer
  if (ausLink) $("lade-status").textContent = "";
  const ziel = ausLink ? $("frage-text") : $("lade-status");
  ziel.textContent = text;
  ziel.classList.toggle("fehler", fehler);
}
let ergebnisse = [];   // je beantworteter Frage (Index wie in `runde`): { frage, richtig, punkte, abstand, klick, naechster, entfernungText }
let nr = 0;            // Index der aktuellen Frage in `runde`
let punkte = 0;
let zustand = "laden"; // laden | start | verlauf | frage | antwort | ende
let tipp = null;       // gesetzt, aber noch nicht abgegeben: { x, y, massstab }

// Mehrspieler
let stand = null;          // Stand der Runde (siehe verbindung.js)
let spieler = [];          // Spieler der Runde mit Farbe und Anzeigename (spielerDarstellen)
let versteckt = new Set(); // auf der Karte ausgeblendete Mitspieler (je Runde gemerkt)
let liveAbmelden = null;
let aktiv = null;          // in der Auswertung aufgeklappte Frage (nicht auf dem Handy)

// ----------------------------------------------------------------- Gemerkter Zustand
// Damit ein Neuladen genau dort weitermacht, wo man war: Frage samt gesetztem Tipp und
// Kartenausschnitt oder die Rückmeldung zur letzten Antwort. Die Antworten selbst liegen beim Server.
const ANSICHT = "leipzig-spiel-ansicht";
const VERSTECKT = "leipzig-spiel-versteckt";
function lesen(schluessel, standard) {
  try {
    return JSON.parse(localStorage.getItem(schluessel)) ?? standard;
  } catch {
    return standard;
  }
}
function schreiben(schluessel, wert) {
  try {
    if (wert === null) localStorage.removeItem(schluessel);
    else localStorage.setItem(schluessel, JSON.stringify(wert));
  } catch {}
}
function ansichtMerken() {
  if (!rundeInfo || (zustand !== "frage" && zustand !== "antwort")) {
    if (zustand !== "laden") schreiben(ANSICHT, null);
    return;
  }
  schreiben(ANSICHT, {
    code: rundeInfo.code, nr, phase: zustand, tipp,
    karte: zustand === "frage" ? karte.ansichtJetzt : null,
  });
}
function gemerkteAnsicht(code) {
  const a = lesen(ANSICHT, null);
  return a?.code === code ? a : null;
}
addEventListener("pagehide", ansichtMerken);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") ansichtMerken();
});

function versteckteLaden(code) {
  return new Set(lesen(VERSTECKT, {})[code] || []);
}
function versteckteMerken() {
  const alle = lesen(VERSTECKT, {});
  delete alle[rundeInfo.code];
  if (versteckt.size) alle[rundeInfo.code] = [...versteckt];
  const codes = Object.keys(alle);
  for (const c of codes.slice(0, Math.max(0, codes.length - 50))) delete alle[c];
  schreiben(VERSTECKT, alle);
}

// ----------------------------------------------------------------- Start
$("start-text").textContent = STARTTEXT;

$("fragetypen-liste").replaceChildren(...FRAGETYPEN.map((ft) => {
  const label = document.createElement("label");
  const input = document.createElement("input");
  input.type = "checkbox";
  input.name = `typ-${ft.schluessel}`;
  const span = document.createElement("span");
  const anzahl = element("small");
  anzahl.id = `anzahl-${ft.schluessel}`;
  span.append(ft.name, anzahl);
  label.append(input, span);
  return label;
}));
verbindeFormular($("rundenwahl"), einst, rundenwahlZeigen);
$("rundenwahl").elements.fragen.addEventListener("input", (ev) => rundenwahlZeigen({ ...einst, fragen: Number(ev.target.value) }));

// Nahverkehr: welche Arten gefragt werden
$("nahverkehr-arten").replaceChildren(...Object.entries(NAHVERKEHR).map(([art, name]) => {
  const label = element("label"), input = element("input"), span = element("span", "", name);
  input.type = "checkbox";
  input.checked = einst.nahverkehr[art];
  input.addEventListener("change", () => {
    einst.nahverkehr[art] = input.checked;
    // mindestens eine Art bleibt
    if (!Object.values(einst.nahverkehr).some(Boolean)) einst.nahverkehr[art] = input.checked = true;
    speichere(einst);
    rundenwahlZeigen();
  });
  label.append(input, span);
  return label;
}));

// Längenfilter: je Fragetyp zwei Regler übereinander, von und bis (Stufen aus LAENGEN)
const LAENGEN_TITEL = { strasse: "Länge der Straßen", gewaesser: "Länge der Gewässer" };
const laengenGrenzwerte = {}; // Fragetyp → [kürzeste, längste] in Metern
$("laengen-filter").replaceChildren(...Object.keys(LAENGEN).map((typ) => {
  const ende = LAENGEN[typ].length - 1;
  const feld = element("fieldset", "laenge");
  feld.id = `laenge-${typ}`;
  const legende = element("legend", "", `${LAENGEN_TITEL[typ]}: `);
  legende.append(element("output"));
  const spur = element("div", "doppelregler");
  const regler = ["mindestens", "höchstens"].map((name, i) => {
    const r = element("input");
    r.type = "range";
    r.min = 0;
    r.max = ende;
    r.value = einst.laengen[typ][i];
    r.setAttribute("aria-label", `${LAENGEN_TITEL[typ]}, ${name}`);
    r.addEventListener("input", () => {
      // Die Regler können sich nicht überholen, mindestens eine Stufe bleibt dazwischen
      const andere = einst.laengen[typ][1 - i];
      const wert = i ? Math.max(Number(r.value), andere + 1) : Math.min(Number(r.value), andere - 1);
      r.value = wert;
      einst.laengen[typ][i] = wert;
      rundenwahlZeigen();
    });
    r.addEventListener("change", () => speichere(einst));
    return r;
  });
  spur.append(...regler);
  feld.append(legende, spur);
  return feld;
}));

rundenwahlZeigen();

/** Rundenwahl auffrischen: Anzahl je Fragetyp, Filter und ob es genug Fragen gibt. */
function rundenwahlZeigen(e = einst) {
  $("nahverkehr-filter").hidden = !e.typen.linie;
  for (const typ of Object.keys(LAENGEN)) {
    const [von, bis] = e.laengen[typ], ende = LAENGEN[typ].length - 1;
    const feld = $(`laenge-${typ}`);
    feld.hidden = !e.typen[typ];
    const text = bereichText(typ, [von, bis], laengenGrenzwerte[typ] || [0, 0]);
    feld.querySelector("output").textContent = laengenGrenzwerte[typ] ? text : "";
    feld.querySelector(".doppelregler").style.cssText = `--von:${von / ende};--bis:${bis / ende}`;
    feld.querySelectorAll("input").forEach((r, i) => {
      r.setAttribute("aria-valuetext", bereichText(typ, i ? [0, bis] : [von, ende], laengenGrenzwerte[typ]));
      // Liegen beide am rechten Rand, muss der linke Regler oben liegen, sonst ließe er sich nicht mehr greifen
      if (!i) r.style.zIndex = von > ende / 2 ? 2 : "";
    });
  }
  if (!daten) return;
  const v = rundenVorschau(daten, e);
  for (const { schluessel: t } of FRAGETYPEN) $(`anzahl-${t}`).textContent = zahl(v.verfuegbar[t]);
  const hinweis = $("runden-hinweis");
  hinweis.hidden = v.gesamt >= e.fragen;
  hinweis.textContent = !v.gesamt ? "Dazu gibt es keine Fragen. Wähle einen größeren Längenbereich oder weitere Fragetypen."
    : `Dazu gibt es nur ${v.gesamt === 1 ? "eine Frage" : `${v.gesamt} Fragen`}, die Runde wird also kürzer.`;
  $("eigene").disabled = !v.gesamt || !verbindung;
}
$("rundenwahl").addEventListener("submit", (ev) => ev.preventDefault());

// Handy-Ansicht: gleiche Bedingung wie der Handy-Abschnitt in style.css
const handy = matchMedia("(max-width: 700px), (max-height: 500px) and (pointer: coarse)");

verbindeFormular($("ebenen-liste"), einst, einstellungenGeaendert);
$("leistung").value = einst.leistung;
$("leistung").addEventListener("change", (ev) => {
  einst.leistung = ev.target.value;
  speichere(einst);
  einstellungenGeaendert();
});
function ebenenZeigen(offen) {
  $("ebenen-liste").hidden = !offen;
  $("ebenen-knopf").setAttribute("aria-expanded", String(offen));
  if (!handy.matches) ebenenOffen(offen);
  raenderSetzen();
}
ebenenZeigen(!handy.matches && ebenenOffen());
$("ebenen-knopf").addEventListener("click", () => ebenenZeigen($("ebenen-liste").hidden));
// Auf dem Handy schließt das Ebenen-Menü, sobald man die Karte berührt
$("karte").addEventListener("pointerdown", () => {
  if (handy.matches && !$("ebenen-liste").hidden) ebenenZeigen(false);
});

/** Teilt der Karte mit, welche Ränder gerade von Titelblatt, Frage oder Leisten verdeckt sind. */
function raenderSetzen() {
  if (!karte) return;
  const sichtbar = (id) => !$(id).hidden && getComputedStyle($(id)).display !== "none";
  const B = karte.rahmenBreite;
  const oben = Math.max(B, ...["kopf", "detail"].filter(sichtbar).map((id) => $(id).getBoundingClientRect().bottom));
  document.documentElement.style.setProperty("--kopf-unten", `${oben}px`);
  if (handy.matches) {
    karte.setzeRand({ links: B, oben, rechts: 0, unten: sichtbar("blaettern") ? $("blaettern").offsetHeight : 0 });
    return;
  }
  const blattOffen = document.body.classList.contains("blatt-offen");
  karte.setzeRand({ links: blattOffen ? $("blatt").offsetWidth : B, oben });
}

/** Handy: Höhe der untersten Leiste, über der Spielstand und Kartenknöpfe schweben (offsetTop ignoriert die Einblend-Animation). */
function untenFreiSetzen() {
  const belegt = ["tipp", "rueckmeldung", "blaettern", "fuss"]
    .map($)
    .filter((el) => el.offsetHeight > 0)
    .map((el) => innerHeight - el.offsetTop);
  document.documentElement.style.setProperty("--unten-frei", `${Math.max(0, ...belegt)}px`);
}
const leistenBeobachter = new ResizeObserver(untenFreiSetzen);
for (const id of ["tipp", "rueckmeldung", "blaettern", "fuss"]) leistenBeobachter.observe($(id));
window.addEventListener("resize", untenFreiSetzen);
window.addEventListener("resize", raenderSetzen);
handy.addEventListener("change", () => {
  if (!handy.matches) kartenAnsichtSchliessen();
  ebenenZeigen(!handy.matches && ebenenOffen());
  einstellungenGeaendert();
});

function einstellungenGeaendert() {
  if (!karte) return;
  karte.setzeOptionen(einst);
  // Auf dem Handy gibt es den Kartenrahmen nur mit Planquadraten, sonst bleibt mehr Platz für die Karte
  karte.setzeRahmen(!handy.matches || einst.planquadrate);
  raenderSetzen();
}

(async () => {
  try {
    ladeText("Karte wird geladen …");
    const verbindungLaden = verbinden();
    daten = await ladeDaten((anteil) => ladeText(`Karte wird geladen … ${Math.round(anteil * 100)} %`));
    karte = new Karte($("karte"), daten, einst.leistung);
    karte.beiKlick = klick;
    karte.beiDoppeltipp = klickZuruecknehmen;
    einstellungenGeaendert();
    raenderSetzen();
    karte.gesamtansicht(false);
    quellenFuellen();
    for (const typ of Object.keys(LAENGEN)) laengenGrenzwerte[typ] = laengenGrenzen(daten, typ);
    verbindung = await verbindungLaden;
    verbindung.beiAusstehend = ausstehendGeaendert;
    ladeText("");
  } catch (e) {
    console.error(e);
    ladeText("Die Kartendaten konnten nicht geladen werden.", true);
    return;
  }
  // Beim ersten Besuch: Namen wählen (nur mit Server – ohne gibt es keine Mitspieler)
  if (verbindung.modus === "server" && !verbindung.ich) await nameFragen(true);
  ichZeigen();
  $("los").disabled = false;
  rundenwahlZeigen();
  if (ausLink) {
    if (verbindung.hinweis) hinweisZeigen(verbindung.hinweis, 8000);
    rundeOeffnen(ausLink);
  } else if (history.state?.verlauf) {
    verlaufZeigen(true);
  } else {
    startseiteZeigen(false);
    if (linkUngueltig) hinweisZeigen("Diesen Runden-Link gibt es nicht.", 6000);
  }
})();

$("los").addEventListener("click", () => rundeOeffnen(tagesrunde()));
$("eigene").addEventListener("click", eigeneRunde);
$("nochmal").addEventListener("click", () => (history.state?.ausVerlauf ? history.back() : startseiteZeigen()));
$("teilen").addEventListener("click", teilen);
$("weiter").addEventListener("click", weiter);
$("abgeben").addEventListener("click", abgeben);
$("kopf-nochmal").addEventListener("click", () => rundeInfo && rundeOeffnen(rundeInfo));
$("kopf-start").addEventListener("click", () => startseiteZeigen());

window.addEventListener("keydown", (ev) => {
  if (ev.target.closest("button, dialog, input")) return;
  if ((ev.key === "Enter" || ev.key === " ") && zustand === "antwort") {
    ev.preventDefault();
    weiter();
  } else if (ev.key === "Enter" && zustand === "frage" && tipp) {
    ev.preventDefault();
    abgeben();
  } else if (ev.key === "Escape" && zustand === "frage" && tipp) {
    tippSetzen(null);
  }
});

for (const b of document.querySelectorAll("#zoom button[data-zoom]")) {
  b.addEventListener("click", () => {
    if (!karte) return;
    if (b.dataset.zoom === "rein") karte.zoomUm(1.8, undefined, undefined, true);
    if (b.dataset.zoom === "raus") karte.zoomUm(1 / 1.8, undefined, undefined, true);
    if (b.dataset.zoom === "alles") karte.gesamtansicht();
  });
}

// ----------------------------------------------------------------- Name
let nameErledigt = null;
/** Fragt nach dem Namen. Beim ersten Mal lässt sich der Dialog nicht abbrechen. → Promise, sobald erledigt. */
function nameFragen(erstesMal = false) {
  const d = $("name-dialog");
  d.dataset.pflicht = erstesMal ? "1" : "";
  $("name-feld").value = erstesMal ? "" : verbindung.ich?.name || "";
  nameSchritt("eingabe");
  d.showModal();
  $("name-feld").focus();
  $("name-feld").select();
  return new Promise((fertig) => {
    nameErledigt = fertig;
  });
}

/**
 * Der Dialog hat zwei Schritte: Name eingeben, und – falls es den Namen schon gibt – die Rückfrage,
 * ob man das selbst ist (dann spielt man auf diesem Gerät als dieser Spieler weiter).
 */
function nameSchritt(schritt, vorhanden = null) {
  const d = $("name-dialog");
  const erstesMal = !!d.dataset.pflicht;
  d.dataset.schritt = schritt;
  d.dataset.vorhanden = vorhanden?.name || "";
  $("name-fehler").hidden = true;
  $("name-feld").hidden = schritt !== "eingabe";
  if (schritt === "eingabe") {
    $("name-titel").textContent = erstesMal ? "Wie willst du heißen?" : "Name ändern";
    $("name-text").textContent = erstesMal ? "Schon auf einem anderen Gerät gespielt? Dann gib denselben Namen ein." : "";
    $("name-text").hidden = !erstesMal;
    $("name-ok").textContent = erstesMal ? "Los geht’s" : "Speichern";
    $("name-abbrechen").textContent = "Abbrechen";
    $("name-abbrechen").hidden = erstesMal;
  } else {
    const { name, runden, zuletzt } = vorhanden;
    $("name-titel").textContent = `Bist du das, ${name}?`;
    $("name-text").textContent = runden
      ? `${name} hat schon ${runden === 1 ? "eine Runde" : `${runden} Runden`} gespielt, zuletzt ${wannText(zuletzt)}.`
      : `${name} ist schon angemeldet, hat aber noch keine Runde gespielt.`;
    $("name-text").hidden = false;
    $("name-ok").textContent = "Ja, das bin ich";
    $("name-abbrechen").textContent = "Anderer Name";
    $("name-abbrechen").hidden = false;
  }
}
function nameDialogSchliessen() {
  $("name-dialog").close();
  nameErledigt?.();
  nameErledigt = null;
}
$("name-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const fehler = (text) => {
    $("name-fehler").textContent = text;
    $("name-fehler").hidden = !text;
  };
  const d = $("name-dialog");
  const rueckfrage = d.dataset.schritt === "rueckfrage";
  const name = rueckfrage ? d.dataset.vorhanden : nameBereinigen($("name-feld").value);
  // Ein vergebener Name führt immer erst zur Rückfrage („Bist du das?“), nie direkt zum Spielerwechsel
  const uebernehmen = rueckfrage;
  if (!name) return fehler("Bitte gib einen Namen mit 1 bis 24 Zeichen ein.");
  const vorher = verbindung.ich?.id;
  $("name-ok").disabled = true;
  try {
    const ich = await verbindung.nameSetzen(name, uebernehmen);
    fehler("");
    // Spieler gewechselt, während schon etwas angezeigt wird: alles für den neuen Spieler neu laden
    // (welche Runde, welche Antworten) – der gemerkte Stand der Ansicht stellt die Runde wieder her.
    if (vorher && ich.id !== vorher) return location.reload();
    ichZeigen();
    nameDialogSchliessen();
  } catch (e) {
    if (e.status === 409 && e.daten?.vorhanden) return nameSchritt("rueckfrage", e.daten.vorhanden);
    fehler(e.status ? e.message : "Keine Verbindung zum Server. Bitte nochmal versuchen.");
  } finally {
    $("name-ok").disabled = false;
  }
});
$("name-dialog").addEventListener("cancel", (ev) => {
  if ($("name-dialog").dataset.pflicht) ev.preventDefault();
  else nameErledigt?.();
});
$("name-abbrechen").addEventListener("click", () => {
  if ($("name-dialog").dataset.schritt !== "rueckfrage") return nameDialogSchliessen();
  nameSchritt("eingabe");
  $("name-feld").focus();
  $("name-feld").select();
});
$("name-aendern").addEventListener("click", () => nameFragen(false));

/** „heute“, „gestern“, „am 3. Dezember“ */
function wannText(zeit) {
  const tage = (t) => Math.floor((t - new Date(t).getTimezoneOffset() * 60000) / 86400000);
  const d = tage(Date.now()) - tage(zeit);
  if (d <= 0) return "heute";
  if (d === 1) return "gestern";
  return `am ${new Date(zeit).toLocaleDateString("de-DE", { day: "numeric", month: "long" })}`;
}

function ichZeigen() {
  const mitName = verbindung?.modus === "server" && !!verbindung.ich;
  $("ich-zeile").hidden = !mitName;
  if (mitName) $("ich-name").textContent = verbindung.ich.name;
  $("verbindung-hinweis").hidden = !verbindung?.hinweis;
  $("verbindung-hinweis").textContent = verbindung?.hinweis || "";
}

// ----------------------------------------------------------------- Hinweise
let hinweisZeit = null;
/** Kurzer Hinweis oben rechts; ohne Dauer bleibt er, bis er ersetzt oder entfernt wird. */
function hinweisZeigen(text, dauer = 0) {
  clearTimeout(hinweisZeit);
  $("hinweis").textContent = text || "";
  $("hinweis").hidden = !text;
  if (text && dauer) hinweisZeit = setTimeout(() => ($("hinweis").hidden = true), dauer);
}
let ausstehendGemeldet = false;
function ausstehendGeaendert(anzahl) {
  if (anzahl) {
    ausstehendGemeldet = true;
    hinweisZeigen(`Keine Verbindung. ${anzahl === 1 ? "Deine Antwort wird" : `${anzahl} Antworten werden`} gespeichert, sobald der Server wieder erreichbar ist.`);
  } else if (ausstehendGemeldet) {
    ausstehendGemeldet = false;
    hinweisZeigen("Wieder verbunden, alle Antworten sind gespeichert.", 3000);
  }
}
function liveStatus(verbunden) {
  $("live-punkt").classList.toggle("getrennt", !verbunden);
  $("live-punkt").title = verbunden ? "Live" : "Verbindung unterbrochen";
}

// ----------------------------------------------------------------- Startseite
/**
 * Zurück zur Startseite (Tagesrunde oder eigene Runde wählen). Eine Runde liegt im Verlauf über der
 * Startseite – dann geht es per history.back() zurück, und die Zurück-Geste tut dasselbe.
 */
function startseiteZeigen(animiert = true, perZurueck = false) {
  // Unter einer Runde aus dem Verlauf liegt noch die Liste, darunter erst die Startseite (weiter in popstate)
  if (!perZurueck && history.state?.runde) return history.go(history.state.ausVerlauf ? -2 : -1);
  if (!perZurueck && history.state?.verlauf) return history.back();
  if (!perZurueck) history.replaceState(null, "", location.pathname);
  blattZeigen("start", animiert);
  $("los").focus({ preventScroll: true });
  rundenUebersichtLaden();
  tagesrundeBeobachten();
}

/** Startseite oder Verlauf ins Titelblatt holen und die Runde dahinter verlassen. */
function blattZeigen(id, animiert) {
  liveBeenden();
  beobachtenBeenden();
  oeffnenNr++; // eine Runde, die noch lädt, soll nicht mehr aufgehen
  zustand = id;
  rundeInfo = null;
  schreiben(ANSICHT, null);
  document.body.classList.remove("karten-ansicht");
  document.body.classList.add("blatt-offen");
  for (const k of ["start", "verlauf", "ende", "kopf", "stand", "rueckmeldung", "kopf-knoepfe"]) $(k).hidden = k !== id;
  tippSetzen(null);
  $("blatt").scrollTop = 0;
  karte.setzeUebersicht(null);
  karte.setzeMarkierung(null);
  karte.setzeAndere(null);
  karte.setzeHoverModus({ typ: "alles" });
  raenderSetzen();
  karte.gesamtansicht(animiert);
}

/*
 * Startseite: Wer spielt die heutige Tagesrunde? Live, ohne selbst als anwesend zu zählen.
 * „Ben spielt gerade. Anna und Carla haben schon gespielt.“ – wer nicht angefangen hat, kommt nicht vor.
 */
let beobachtenAbmelden = null;
let beobachteterCode = null;
let tagesStand = null;
function tagesrundeBeobachten() {
  beobachtenBeenden();
  const code = tagesrunde().code;
  beobachteterCode = code;
  beobachtenAbmelden = verbindung.abonnieren(code, (s) => {
    tagesStand = s;
    tagesInfoZeigen();
  }, null, { zuschauen: true });
}
function beobachtenBeenden() {
  beobachtenAbmelden?.();
  beobachtenAbmelden = null;
  beobachteterCode = null;
  tagesStand = null;
}
function tagesInfoZeigen() {
  const s = tagesStand;
  const andere = s ? spielerDarstellen(s.spieler).filter((p) => !p.ich) : [];
  const gruppe = (...arten) => andere.filter((p) => arten.includes(spielerStatus(p, s.anzahl))).map((p) => p.anzeige);
  const spielt = gruppe("denkt");
  const saetze = [satz(spielt, "spielt"), satz(gruppe("schaut", "fertig"), "gespielt"), satz(gruppe("geschlossen", "pausiert"), "angefangen")]
    .filter(Boolean);
  const info = $("tages-info");
  info.hidden = !saetze.length;
  info.classList.toggle("live", spielt.length > 0);
  info.textContent = saetze.map((t) => `${t}.`).join(" ");
}

// Zurück im Tab (z. B. am nächsten Morgen): Knopf und Liste auffrischen, ggf. die neue Tagesrunde beobachten
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || zustand !== "start") return;
  if (beobachteterCode !== tagesrunde().code) tagesrundeBeobachten();
  rundenUebersichtLaden();
});

/** Knopf der Tagesrunde (starten / fortsetzen / ansehen) und die zuletzt gespielten Runden. */
async function rundenUebersichtLaden() {
  let runden = [];
  try {
    runden = await verbindung.meineRunden();
  } catch (e) {
    console.warn(e);
  }
  if (zustand !== "start") return;
  const heute = tagesrunde().code;
  const t = runden.find((r) => r.code === heute);
  $("los").textContent = !t?.beantwortet ? "Tagesrunde starten"
    : t.beantwortet < t.fragen ? `Tagesrunde fortsetzen · ${t.beantwortet}/${t.fragen}`
      : `Tagesrunde ansehen · ${zahl(t.punkte)} Punkte`;

  // Unfertige Runden verschwinden eine Stunde nach der letzten Antwort aus der Liste
  const offenBis = Date.now() - 3600_000;
  const liste = runden
    .filter((r) => r.code !== heute && rundeAusCode(r.code) && (r.beantwortet >= r.fragen || (r.zuletzt ?? r.beitritt) > offenBis))
    .slice(0, 5);
  $("meine-runden-bereich").hidden = !runden.length;
  $("meine-runden").hidden = !liste.length;
  $("meine-runden").replaceChildren(...liste.map((r) => rundenZeile(r)));
}

/** Eine Runde als Zeile (Startseite und Verlauf); `datum`: auch, wann sie gespielt wurde. */
function rundenZeile(r, datum = false) {
  const info = rundeAusCode(r.code);
  const fertig = istFertig(r);
  const knopf = element("button", fertig ? "fertig" : "offen");
  knopf.type = "button";
  const was = element("span", "was", info.tag ? `Tagesrunde ${tagText(info.tag)}` : `Eigene Runde · ${r.fragen} Fragen`);
  const filter = Object.entries(info.opt.laengen || {})
    .map(([t, bereich]) => `${FRAGETYPEN.find((ft) => ft.schluessel === t).name} ${bereichText(t, bereich)}`);
  const arten = info.opt.nahverkehr;
  if (arten) filter.push(`Nahverkehr: ${Object.keys(arten).filter((a) => arten[a]).map((a) => NAHVERKEHR[a]).join(", ")}`);
  const unter = [
    datum && new Date(r.zuletzt ?? r.beitritt).toLocaleDateString("de-DE", { day: "numeric", month: "short" }),
    !fertig && `${r.beantwortet} von ${r.fragen} beantwortet`,
    r.anwesend?.length ? satz(r.anwesend, "spielt")
      : r.spieler > 1 && (fertig && r.platz ? `Platz ${r.platz} von ${r.spieler}` : `${r.spieler} Spieler`),
    ...filter,
  ].filter(Boolean);
  if (unter.length) was.append(element("small", "", unter.join(" · ")));
  const status = element("span", "status", fertig ? zahl(r.punkte) : "Weiterspielen");
  if (fertig) status.append(element("small", "", ` / ${zahl(r.fragen * PUNKTE.max)}`));
  knopf.append(was, status);
  knopf.addEventListener("click", () => rundeOeffnen(info));
  const li = element("li");
  li.dataset.schluessel = r.code;
  li.append(knopf);
  return li;
}
const istFertig = (r) => r.beantwortet >= r.fragen;

// ----------------------------------------------------------------- Verlauf
const VERLAUF_SEITE = 40; // so viele Zeilen auf einmal
const VERLAUF_FILTER = [
  { name: "Alle", passt: () => true },
  { name: "Tagesrunden", passt: (r) => r.code.startsWith("tag-") },
  { name: "Eigene", passt: (r) => !r.code.startsWith("tag-") },
  { name: "Offen", passt: (r) => !istFertig(r) },
];
let verlauf = null; // alle eigenen Runden, neueste zuerst
let verlaufFilter = 0;
let verlaufSichtbar = VERLAUF_SEITE;
let verlaufScroll = 0;

async function verlaufLaden() {
  verlauf = (await verbindung.meineRunden(true)).filter((r) => r.fragen && rundeAusCode(r.code));
}
const verlaufGefiltert = () => (verlauf || []).filter(VERLAUF_FILTER[verlaufFilter].passt);

/** Alle gespielten Runden. Liegt im Browserverlauf zwischen Startseite und Runde. */
async function verlaufZeigen(perZurueck = false) {
  if (!perZurueck) {
    history.pushState({ verlauf: true }, "", location.pathname);
    verlaufFilter = 0;
    verlaufSichtbar = VERLAUF_SEITE;
    verlaufScroll = 0;
  }
  blattZeigen("verlauf", false);
  verlaufFuellen(); // beim Zurückkommen gleich die bekannte Liste an der alten Stelle
  $("blatt").scrollTop = verlaufScroll;
  if (!verlauf) $("verlauf-status").textContent = "Runden werden geladen …";
  try {
    await verlaufLaden();
  } catch (e) {
    console.warn(e);
    if (zustand === "verlauf") $("verlauf-status").textContent = "Die Runden konnten nicht geladen werden. Bitte später nochmal versuchen.";
    return;
  }
  if (zustand === "verlauf") verlaufFuellen();
}

function verlaufFuellen() {
  const alle = verlauf || [];
  const beantwortet = alle.reduce((s, r) => s + r.beantwortet, 0);
  const fertige = alle.filter(istFertig);
  const zahlen = [
    ["Runden", zahl(fertige.length)],
    ["Punkte je Frage", beantwortet ? Math.round(alle.reduce((s, r) => s + r.punkte, 0) / beantwortet) : "–"],
    ["Beste Runde", fertige.length ? `${Math.round(Math.max(...fertige.map((r) => r.punkte / (r.fragen * PUNKTE.max))) * 100)} %` : "–"],
  ];
  $("verlauf-zahlen").hidden = !alle.length;
  $("verlauf-zahlen").replaceChildren(...zahlen.map(([name, wert]) => {
    const div = element("div");
    div.append(element("dt", "", name), element("dd", "", wert));
    return div;
  }));

  $("verlauf-filter").hidden = !alle.length;
  $("verlauf-filter").replaceChildren(...VERLAUF_FILTER.map((f, i) => {
    const b = element("button", "", f.name);
    b.type = "button";
    b.append(element("small", "", zahl(alle.filter(f.passt).length)));
    b.setAttribute("aria-pressed", String(i === verlaufFilter));
    b.addEventListener("click", () => {
      verlaufFilter = i;
      verlaufSichtbar = VERLAUF_SEITE;
      verlaufFuellen();
      $("verlauf-filter").children[i].focus({ preventScroll: true });
    });
    return b;
  }));

  const liste = verlaufGefiltert();
  $("verlauf-status").textContent = !verlauf ? "" : !alle.length ? "Du hast noch keine Runde gespielt."
    : !liste.length ? "Hier ist noch nichts." : "";
  // Nach Monaten gruppiert
  const gruppen = [];
  for (const r of liste.slice(0, verlaufSichtbar)) {
    const monat = new Date(r.beitritt).toLocaleDateString("de-DE", { month: "long", year: "numeric" });
    if (gruppen.at(-1)?.monat !== monat) gruppen.push({ monat, ul: element("ul", "runden-liste") });
    gruppen.at(-1).ul.append(rundenZeile(r, true));
  }
  $("verlauf-liste").replaceChildren(...gruppen.flatMap((g) => [element("h2", "monat", g.monat), g.ul]));
  $("verlauf-mehr").hidden = liste.length <= verlaufSichtbar;
}

$("verlauf-oeffnen").addEventListener("click", () => verlaufZeigen());
$("verlauf-zurueck").addEventListener("click", () => startseiteZeigen());
$("verlauf-mehr").addEventListener("click", () => {
  verlaufSichtbar += VERLAUF_SEITE;
  verlaufFuellen();
});

/** Auswertung einer Runde aus dem Verlauf: zur nächstälteren oder -neueren fertigen Runde blättern. */
async function rundenBlaetternZeigen() {
  const nav = $("runden-blaettern");
  const ausVerlauf = !!history.state?.ausVerlauf;
  $("nochmal").textContent = ausVerlauf ? "Zurück zu deinen Runden" : "Zur Startseite";
  nav.hidden = true;
  if (!ausVerlauf) return;
  const code = rundeInfo.code;
  if (!verlauf) await verlaufLaden().catch((e) => console.warn(e)); // nach dem Neuladen der Seite
  if (zustand !== "ende" || rundeInfo?.code !== code) return;
  const liste = verlaufGefiltert().filter(istFertig);
  const i = liste.findIndex((r) => r.code === code);
  if (i < 0 || liste.length < 2) return;
  nav.hidden = false;
  $("runde-position").textContent = `${i + 1} / ${liste.length}`;
  for (const [id, ziel] of [["runde-aelter", liste[i + 1]], ["runde-neuer", liste[i - 1]]]) {
    $(id).disabled = !ziel;
    $(id).onclick = () => rundeOeffnen(rundeAusCode(ziel.code));
  }
}

// ----------------------------------------------------------------- Runde
function eigeneRunde() {
  const opt = { fragen: einst.fragen, typen: { ...einst.typen }, ...einschraenkungen(einst) };
  const { code } = zufallsRunde(daten, opt);
  rundeOeffnen({ code, opt });
}

function liveBeenden() {
  liveAbmelden?.();
  liveAbmelden = null;
}

let oeffnenNr = 0;
/**
 * Öffnet eine Runde (info = { code, opt, tag? }) und macht dort weiter, wo man war: bei der nächsten
 * offenen Frage (mit gemerktem Tipp), der Rückmeldung zur letzten Antwort oder der Auswertung.
 */
async function rundeOeffnen(info) {
  const aufruf = ++oeffnenNr;
  liveBeenden();
  beobachtenBeenden();
  if (zustand === "verlauf") verlaufScroll = $("blatt").scrollTop;
  zustand = "laden";
  rundeInfo = info;
  // Eigener Eintrag im Verlauf über der Startseite (auch beim Start aus einem Link), damit „Zurück“
  // zur Startseite führt; Runde neu laden oder wechseln ersetzt den Eintrag nur
  const adresse = location.pathname + linkSuche(info);
  const ausVerlauf = !!(history.state?.verlauf || history.state?.ausVerlauf);
  if (history.state?.runde) history.replaceState({ runde: info, ausVerlauf }, "", adresse);
  else {
    if (ausLink && aufruf === 1) history.replaceState(null, "", location.pathname);
    history.pushState({ runde: info, ausVerlauf }, "", adresse);
  }
  document.body.classList.remove("blatt-offen", "karten-ansicht");
  for (const id of ["stand", "rueckmeldung", "kopf-knoepfe", "kopf-mitspieler", "frage-regel"]) $(id).hidden = true;
  $("kopf").hidden = false;
  $("frage-text").textContent = "Runde wird geladen …";
  $("frage-text").classList.remove("fehler");
  $("fortschritt-balken").style.width = "0";
  tippSetzen(null);
  karte.setzeMarkierung(null);
  karte.setzeUebersicht(null);
  karte.setzeAndere(null);
  karte.setzeHoverModus(null);
  raenderSetzen();

  let r;
  try {
    r = await verbindung.rundeOeffnen(info, daten);
  } catch (e) {
    if (aufruf !== oeffnenNr) return;
    // Cookie verloren (z. B. Browserdaten gelöscht): neu anmelden und nochmal
    if (e.status === 401) {
      await nameFragen(true);
      ichZeigen();
      return rundeOeffnen(info);
    }
    console.warn(e);
    return rundeFehler(e.status ? e.message : "Keine Verbindung zum Server. Bitte gleich nochmal versuchen.");
  }
  if (aufruf !== oeffnenNr) return;
  runde = r.fragen.filter(Boolean);
  if (!runde.length) return rundeFehler("Diese Runde passt nicht mehr zu den aktuellen Kartendaten.");

  ergebnisse = [];
  aktiv = null;
  versteckt = versteckteLaden(info.code);
  standUebernehmen(r.stand, false);
  if (!ergebnisse.length) merkeRunde(runde);
  liveAbmelden = verbindung.abonnieren(info.code, (s) => {
    if (rundeInfo?.code === info.code) standUebernehmen(s, true);
  }, liveStatus);
  $("stand-gesamt").textContent = runde.length;

  if (ergebnisse.length >= runde.length) return auswertungZeigen();
  $("stand").hidden = false;
  const gemerkt = gemerkteAnsicht(info.code);
  if (gemerkt?.phase === "antwort" && gemerkt.nr === ergebnisse.length - 1) antwortZeigen(gemerkt.nr, true);
  else frageZeigen(ergebnisse.length, gemerkt?.phase === "frage" && gemerkt.nr === ergebnisse.length ? gemerkt : null);
}

function rundeFehler(text) {
  zustand = "laden";
  $("frage-text").textContent = text;
  $("frage-text").classList.add("fehler");
  $("kopf-knoepfe").hidden = false;
  raenderSetzen();
}

/** Frage i zeigen; `gemerkt` stellt Tipp und Kartenausschnitt nach einem Neuladen wieder her. */
function frageZeigen(i, gemerkt = null) {
  nr = i;
  const f = runde[nr];
  zustand = "frage";
  $("kopf").hidden = false;
  $("frage-text").textContent = f.text;
  regelZeigen(f);
  $("frage-text").classList.remove("fehler");
  $("stand").hidden = false;
  $("stand-frage").textContent = nr + 1;
  standPunkte();
  $("fortschritt-balken").style.width = `${(nr / runde.length) * 100}%`;
  $("rueckmeldung").hidden = true;
  karte.setzeMarkierung(null);
  karte.setzeAndere(null);
  karte.setzeHoverModus({ typ: f.typ, kategorie: f.el.kategorie, sbahn: !!f.el.sbahn });
  kopfMitspielerZeigen();
  raenderSetzen();
  if (gemerkt?.karte) karte.fliegeZu(gemerkt.karte, false);
  else karte.gesamtansicht();
  tippSetzen(gemerkt?.tipp || null);
}

/** Unter der Frage: wie es für diesen Fragetyp Punkte gibt. */
function regelZeigen(f) {
  $("frage-regel").textContent = punkteRegel(f);
  $("frage-regel").hidden = false;
}

/** Ein Klick setzt nur den Tipp; erst „Antwort abgeben“ wertet ihn aus. */
let tippVorKlick; // Tipp vor dem letzten Klick (undefined: nichts zurückzunehmen)
function klick(x, y) {
  if (zustand !== "frage") return;
  tippVorKlick = tipp;
  // Der Maßstab beim Setzen bestimmt die Toleranz – späteres Herauszoomen vergrößert sie nicht.
  tippSetzen({ x, y, massstab: karte.massstab });
  navigator.vibrate?.(8);
}
/** Doppeltippen zum Zoomen: das erste Tippen setzt keinen Tipp, der vorige bleibt. */
function klickZuruecknehmen() {
  if (zustand === "frage" && tippVorKlick !== undefined) tippSetzen(tippVorKlick);
  tippVorKlick = undefined;
}

function tippSetzen(t) {
  tipp = t;
  karte?.setzeTipp(t && { x: t.x, y: t.y });
  $("tipp").hidden = !t;
  if (zustand === "frage") ansichtMerken();
}

/** Ergebnis einer gespeicherten Antwort { nr, x, y, punkte, abstand, nx, ny }. */
function ergebnisAus(frage, a) {
  return {
    frage, punkte: a.punkte, richtig: a.punkte === PUNKTE.max, abstand: a.abstand,
    naechster: { x: a.nx, y: a.ny }, entfernungText: formatEntfernung(a.abstand), klick: { x: a.x, y: a.y },
  };
}

function abgeben() {
  if (zustand !== "frage" || !tipp) return;
  const { x, y, massstab } = tipp;
  const f = runde[nr];
  // Sofort selbst auswerten (gleiche Logik wie der Server), damit die Rückmeldung ohne Wartezeit kommt.
  // Der Server rechnet nach; seine Punkte gelten.
  const erg = auswerten(f, x, y, massstab);
  const antwort = { nr: f.nr, x, y, massstab, punkte: erg.punkte, abstand: erg.abstand, nx: erg.naechster.x, ny: erg.naechster.y };
  ergebnisse[nr] = ergebnisAus(f, antwort);
  punkteZaehlen();
  zustand = "antwort";
  tippSetzen(null);
  antwortZeigen(nr, true);
  const code = rundeInfo.code, i = nr;
  const bekannt = andereFuerKarte(i).length;
  verbindung.abgeben(code, antwort)
    .then((r) => {
      if (!r?.stand || rundeInfo?.code !== code) return;
      standUebernehmen(r.stand, true);
      // Die Antworten der anderen gibt der Server erst nach der eigenen heraus: jetzt den Ausschnitt
      // einmal so wählen, dass alle Guesses zu sehen sind (später eintreffende verschieben die Karte nicht).
      if (zustand === "antwort" && nr === i && andereFuerKarte(i).length > bekannt) markieren(i, true);
    })
    .catch((e) => console.warn(e));
}

/** Rückmeldung zur Antwort auf Frage i (auch nach dem Neuladen). */
function antwortZeigen(i, zoomen) {
  nr = i;
  zustand = "antwort";
  const e = ergebnisse[i];
  $("kopf").hidden = false;
  $("frage-text").textContent = e.frage.text;
  regelZeigen(e.frage);
  $("stand").hidden = false;
  $("stand-frage").textContent = i + 1;
  karte.setzeHoverModus(null);
  tippSetzen(null);
  kopfMitspielerZeigen();
  rueckmeldungZeigen(e, i);
  markieren(i, zoomen);
  standPunkte();
  $("fortschritt-balken").style.width = `${((i + 1) / runde.length) * 100}%`;
  ansichtMerken();
}

function weiter() {
  if (zustand !== "antwort") return;
  // Erste offene Frage (falls in einem anderen Tab schon weitergespielt wurde)
  if (ergebnisse.length < runde.length) frageZeigen(ergebnisse.length);
  else auswertungZeigen();
}

function punkteZaehlen() {
  punkte = ergebnisse.reduce((s, e) => s + e.punkte, 0);
}

// ----------------------------------------------------------------- Mitspieler
/**
 * Übernimmt einen neuen Stand der Runde (beim Öffnen, nach der eigenen Antwort und live, sobald
 * jemand antwortet, beitritt oder sich umbenennt) und aktualisiert, was gerade zu sehen ist.
 */
function standUebernehmen(s, istLive) {
  const alt = stand;
  stand = s;
  spieler = spielerDarstellen(s.spieler);
  const ich = spieler.find((p) => p.ich)?.id;
  const meine = new Map(s.antworten.filter((a) => a.spieler === ich).map((a) => [a.nr, a]));
  const bestaetigt = [];
  for (const f of runde) {
    const a = meine.get(f.nr);
    if (!a) break;
    bestaetigt.push(ergebnisAus(f, a));
  }
  // Eigene Antworten, die der Server noch nicht kennt, nicht verlieren
  const vorher = ergebnisse;
  ergebnisse = bestaetigt.length >= vorher.length ? bestaetigt : [...bestaetigt, ...vorher.slice(bestaetigt.length)];
  punkteZaehlen();
  if (!istLive) return;

  if (zustand === "frage" && ergebnisse.length > nr) {
    antwortZeigen(nr, true); // in einem anderen Tab beantwortet
  } else if (zustand === "frage") {
    kopfMitspielerZeigen();
  } else if (zustand === "antwort") {
    const neu = ergebnisse[nr], alt = vorher[nr];
    // Galt eine andere Antwort (zuerst in einem anderen Tab abgegeben), diese zeigen
    if (alt && neu && (neu.klick.x !== alt.klick.x || neu.klick.y !== alt.klick.y || neu.punkte !== alt.punkte)) {
      antwortZeigen(nr, true);
    } else {
      chipsFuellen($("rm-andere"), nr);
      karte.setzeAndere(andereFuerKarte(nr));
    }
    standPunkte();
  } else if (zustand === "ende") {
    auswertungAktualisieren();
    if (alt) neuigkeitenMelden(alt, s);
  }
}

/** In der Auswertung: kleiner Hinweis, wenn jemand geguesst hat oder neu mitspielt. */
function neuigkeitenMelden(alt, neu) {
  const bekannt = new Set(alt.antworten.map((a) => `${a.spieler} ${a.nr}`));
  const neueJe = new Map();
  for (const a of neu.antworten) {
    const s = spielerVon(a.spieler);
    if (!s || s.ich || bekannt.has(`${a.spieler} ${a.nr}`)) continue;
    if (!neueJe.has(s)) neueJe.set(s, []);
    neueJe.get(s).push(a);
  }
  const alteSpieler = new Set(alt.spieler.map((p) => p.id));
  for (const s of spieler) {
    if (!s.ich && !alteSpieler.has(s.id) && !neueJe.has(s)) toast(`${s.anzeige} spielt jetzt mit`, { farbe: s.farbe });
  }
  for (const [s, liste] of neueJe) {
    const a = liste.at(-1);
    const i = runde.findIndex((f) => f.nr === a.nr);
    if (i < 0) continue;
    toast(liste.length > 1 ? `${s.anzeige} hat ${liste.length}-mal geguesst` : `${s.anzeige} hat geguesst`, {
      farbe: s.farbe,
      unter: `Frage ${i + 1}: ${a.punkte === PUNKTE.max ? "Volltreffer" : `${formatEntfernung(a.abstand)} daneben`} · ${a.punkte} Punkte`,
      beiKlick: () => frageInAuswertung(i),
    });
  }
}

/** Auswertung: Frage i auswählen und auf der Karte zeigen (auf dem Handy bildschirmfüllend). */
function frageInAuswertung(i) {
  if (zustand !== "ende") return;
  if (handy.matches) return kartenAnsicht(i);
  aktiv = i;
  endeListeFuellen();
  markieren(i, true);
  $("ende-liste").children[i]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

/** Kurze Meldung oben rechts, verschwindet nach ein paar Sekunden; höchstens drei gleichzeitig. */
function toast(text, { unter, farbe, beiKlick } = {}) {
  const el = element(beiKlick ? "button" : "div", "toast kasten");
  if (beiKlick) {
    el.type = "button";
    el.title = "Auf der Karte zeigen";
  }
  const zeichen = element("i", "zeichen");
  if (farbe) zeichen.style.setProperty("--farbe", farbe);
  const textEl = element("span", "toast-text", text);
  if (unter) textEl.append(element("small", "", unter));
  el.append(zeichen, textEl);
  const weg = () => {
    el.classList.add("weg");
    setTimeout(() => el.remove(), 250);
  };
  el.addEventListener("click", () => {
    beiKlick?.();
    weg();
  });
  const liste = $("toasts");
  liste.prepend(el);
  while (liste.children.length > 3) liste.lastElementChild.remove();
  setTimeout(weg, 6000);
}

/** Fragekopf: was die Mitspieler gerade tun („Ben denkt gerade nach“). Nur während einer Frage. */
function kopfMitspielerZeigen() {
  const el = $("kopf-mitspieler");
  const texte = zustand === "frage" ? anwesenheitsSaetze(mitspieler(), ["denkt", "schaut", "geschlossen"]) : [];
  const vorher = el.hidden;
  el.hidden = !texte.length;
  el.textContent = texte.join(" · ");
  el.classList.toggle("live", mitspieler().some((s) => s.anwesend));
  if (vorher !== el.hidden) raenderSetzen();
}

/** Sätze je Status, z. B. ["Ben und Carla denken gerade nach", "Anna hat das Spiel geschlossen"]. */
function anwesenheitsSaetze(liste, arten) {
  return arten
    .map((art) => satz(liste.filter((s) => spielerStatus(s, runde.length) === art).map((s) => s.anzeige), art))
    .filter(Boolean);
}

// Texte wie „hat das Spiel geschlossen“ laufen nach einer Weile ab
setInterval(() => {
  if (zustand === "frage") kopfMitspielerZeigen();
  else if (zustand === "antwort") chipsFuellen($("rm-andere"), nr);
  else if (zustand === "ende") ranglisteFuellen(platzierung());
  else if (zustand === "start" && tagesStand) tagesInfoZeigen();
}, 60_000);

const spielerVon = (id) => spieler.find((s) => s.id === id);
const mitspieler = () => spieler.filter((s) => !s.ich);

/** Alle Antworten auf Frage i (die eigene aus `ergebnisse`), beste zuerst: [{ s, punkte, abstand, … }]. */
function antwortenZu(i) {
  const f = runde[i];
  const liste = (stand?.antworten || [])
    .filter((a) => a.nr === f.nr)
    .map((a) => ({ ...a, s: spielerVon(a.spieler) }))
    .filter((a) => a.s && !a.s.ich);
  const ich = spieler.find((s) => s.ich);
  const e = ergebnisse[i];
  if (ich && e) liste.push({ s: ich, punkte: e.punkte, abstand: e.abstand, x: e.klick.x, y: e.klick.y });
  return liste.sort((a, b) => b.punkte - a.punkte || a.abstand - b.abstand);
}

/** Antworten der eingeblendeten Mitspieler auf Frage i – für die Karte. */
function andereFuerKarte(i) {
  return antwortenZu(i)
    .filter((a) => !a.s.ich && !versteckt.has(a.s.id))
    .map((a) => ({
      x: a.x, y: a.y, nx: a.nx, ny: a.ny, richtig: a.punkte === PUNKTE.max, entfernung: formatEntfernung(a.abstand),
      farbe: a.s.farbe, kuerzel: a.s.kuerzel, name: a.s.anzeige,
    }));
}

/** Kleines Farbzeichen eines Spielers (eigener: Pin-Form). */
function farbzeichen(s) {
  const i = element("i", s.ich ? "zeichen ich" : "zeichen");
  if (!s.ich) i.style.setProperty("--farbe", s.farbe);
  return i;
}

/** Mitspieler-Ergebnisse zu Frage i als kleine Marken: wer wie viele Punkte, wer fehlt noch. */
function chipsFuellen(ziel, i) {
  const andere = mitspieler();
  ziel.hidden = !andere.length;
  if (!andere.length) return ziel.replaceChildren();
  const MAX = 10;
  const alle = antwortenZu(i);
  let gezeigt = alle.slice(0, MAX);
  const ich = alle.find((a) => a.s.ich);
  if (ich && !gezeigt.includes(ich)) gezeigt = [...gezeigt.slice(0, MAX - 1), ich];
  const kinder = gezeigt.map((a) => {
    const platz = 1 + alle.filter((b) => b.punkte > a.punkte).length;
    const chip = element("span", `chip${a.s.ich ? " ich" : ""}${versteckt.has(a.s.id) ? " versteckt" : ""}`);
    chip.title = `${platz}. ${a.s.anzeige}: ${a.punkte === PUNKTE.max ? "Volltreffer" : `${formatEntfernung(a.abstand)} daneben`}`;
    chip.append(farbzeichen(a.s), element("span", "name", a.s.ich ? "Du" : a.s.anzeige), element("b", "", a.punkte));
    return chip;
  });
  if (alle.length > gezeigt.length) kinder.push(element("span", "chip mehr", `+${alle.length - gezeigt.length}`));
  // Wer diese Frage noch nicht beantwortet hat: was er gerade tut
  const offen = andere.filter((s) => !alle.some((a) => a.s === s));
  const texte = anwesenheitsSaetze(offen, ["denkt", "geschlossen"]);
  const pausiert = offen.filter((s) => spielerStatus(s, runde.length) === "pausiert").map((s) => s.anzeige);
  if (pausiert.length) texte.push(`noch offen bei ${namensliste(pausiert)}`);
  if (texte.length) {
    const el = element("span", `offen${offen.some((s) => s.anwesend) ? " live" : ""}`, texte.join(" · "));
    kinder.push(el);
  }
  ziel.replaceChildren(...kinder);
}

/** Zeigt die Lösung einer Frage auf der Karte (auch aus der Auswertung heraus). */
function markieren(i, zoomen) {
  const e = ergebnisse[i];
  const f = e.frage;
  const el = f.el;
  const labelPunkt = f.typ === "ortsteil" || (f.typ === "ort" && el.geomtyp !== "linie") ? { x: el.x, y: el.y } : e.naechster;
  karte.setzeMarkierung({
    typ: f.typ, element: el, klick: e.klick, richtig: e.richtig, teil: !e.richtig && e.punkte > 0,
    naechster: e.naechster, entfernungText: e.entfernungText,
    label: f.name, labelPunkt,
  });
  const andere = andereFuerKarte(i);
  karte.setzeAndere(andere);
  if (zoomen) {
    // Ausschnitt mit Klick und Lösung: Klick, nächster Punkt der Lösung und Beschriftung.
    // Flächen (Ortsteil, Park, See …) kommen ganz dazu; bei Linien (Straße, Fluss, Bahnlinie)
    // nur der Abschnitt beim Klick – sonst würde bei langen Linien der Klick zu klein.
    // Dazu die eingeblendeten Mitspieler, damit alle Guesses zu sehen sind.
    const pkte = [e.klick, e.naechster, labelPunkt, ...andere];
    let r = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of pkte) r = [Math.min(r[0], p.x), Math.min(r[1], p.y), Math.max(r[2], p.x), Math.max(r[3], p.y)];
    if (f.typ === "ortsteil" || (f.typ === "ort" && el.geomtyp === "flaeche")) {
      r = [Math.min(r[0], el.rahmen[0]), Math.min(r[1], el.rahmen[1]), Math.max(r[2], el.rahmen[2]), Math.max(r[3], el.rahmen[3])];
    }
    // Platz für die Rückmeldung unten lassen
    const unten = zustand === "ende" ? 0 : $("rueckmeldung").offsetHeight + 10;
    karte.zeigeRahmen(r, true, 900, unten);
  }
}

function rueckmeldungZeigen(e, i) {
  const f = e.frage;
  const box = $("rueckmeldung");
  const art = e.richtig ? "richtig" : e.punkte > 0 ? "teil" : "falsch";
  box.classList.remove("richtig", "teil", "falsch");
  box.classList.add(art);
  $("rm-titel").textContent =
    art === "richtig" ? "Volltreffer"
      : art === "teil" && e.punkte >= 40 ? `Knapp vorbei, ${e.entfernungText} daneben`
        : `${e.entfernungText} daneben`;
  $("rm-punkte").textContent = `+${e.punkte}`;

  $("rm-klick").textContent = e.richtig ? "" : beschreibeKlick(e.klick.x, e.klick.y, f);

  const info = $("rm-info");
  info.replaceChildren();
  const fett = document.createElement("b");
  fett.textContent = f.name;
  info.append(fett);
  let satz = "";
  if (f.typ === "ortsteil") {
    const n = nachbarn(f.el);
    if (n.length) satz = ` grenzt an ${ortsteilListe(n)}.`;
  } else if (f.typ === "ort" && f.el.geomtyp === "linie") {
    const ots = ortsteileEntlang(f.el);
    const verb = ["Fluss", "Bach"].includes(f.el.kategorie) ? "fließt durch" : ots.length > 1 ? "verläuft durch" : "liegt in";
    if (ots.length) satz = ` ${verb} ${ortsteilListe(ots)}.`;
  } else if (f.typ === "linie" || f.typ === "strasse") {
    const ots = ortsteileEntlang(f.el);
    const verb = f.typ === "linie" ? "fährt durch" : ots.length > 1 ? "verläuft durch" : "liegt in";
    if (ots.length) satz = ` ${verb} ${ortsteilListe(ots)}.`;
  } else {
    const p = f.typ === "haltestelle" ? { x: f.el.punkte[0][0], y: f.el.punkte[0][1] } : { x: f.el.x, y: f.el.y };
    const otL = ortsteilBei(daten, p.x, p.y);
    if (otL) satz = ` liegt in ${otL.name}.`;
    const linien = f.typ === "haltestelle" ? f.el.linien || [] : [];
    if (linien.length) satz += ` Hier ${linien.length > 1 ? "halten" : "hält"} ${aufzaehlung(linien)}.`;
  }
  info.append(satz);

  const persoenlich = $("rm-persoenlich");
  persoenlich.hidden = !(f.typ === "ort" && f.el.text);
  persoenlich.textContent = f.el.text || "";

  chipsFuellen($("rm-andere"), i);

  $("weiter").textContent = ergebnisse.length < runde.length ? "Nächste Frage" : "Zur Auswertung";
  box.hidden = false;
  $("weiter").focus({ preventScroll: true });
}

// ----------------------------------------------------------------- Zusatzinfos

/** Was liegt dort, wo geklickt wurde? Ortsteil plus nächster Ort, benannte Fläche oder Straße. */
function beschreibeKlick(x, y, frage) {
  const ot = ortsteilBei(daten, x, y);
  let objekt = null;

  let best = Infinity;
  for (const o of daten.orte) {
    if (o === frage.el || abstandZuRahmen(x, y, o.rahmen) > o.radius_m) continue;
    const d = o.geomtyp === "flaeche" && punktInRingen(x, y, o.geom) ? 0
      : naechsterPunkt(x, y, o.geom, o.geomtyp === "flaeche").d;
    if (d <= o.radius_m && d < best) {
      best = d;
      objekt = o.name;
    }
  }
  if (!objekt) {
    let kleinste = Infinity;
    for (const h of daten.hintergrund) {
      if (!h.name || h.typ !== "flaeche" || h.art === "stadt" || abstandZuRahmen(x, y, h.rahmen) > 0) continue;
      const g = (h.rahmen[2] - h.rahmen[0]) * (h.rahmen[3] - h.rahmen[1]);
      if (g < kleinste && punktInRingen(x, y, h.geom)) {
        kleinste = g;
        objekt = h.name;
      }
    }
  }
  let strasse = null;
  if (!objekt) {
    const st = strasseBei(daten, x, y);
    if (st && st.name !== frage.el.name) strasse = st.name;
  }

  const wo = objekt ? `bei „${objekt}“` : strasse ? `nahe „${strasse}“` : "";
  if (ot) return `Dein Klick lag in ${ot.name}${wo ? ", " + wo : ""}.`;
  return wo ? `Dein Klick lag ${wo}.` : "";
}

/** "A, B und C" */
function aufzaehlung(namen) {
  return namen.length > 1 ? `${namen.slice(0, -1).join(", ")} und ${namen.at(-1)}` : namen[0];
}

/** Stadtteile im Akkusativ, höchstens sechs: "A, B, … und 3 weitere Stadtteile". */
function ortsteilListe(ortsteile, max = 6) {
  const namen = ortsteile.map((o) => o.name);
  const rest = namen.length - max;
  if (rest <= 0) return aufzaehlung(namen);
  return `${namen.slice(0, max).join(", ")} und ${rest === 1 ? "einen weiteren Stadtteil" : `${rest} weitere Stadtteile`}`;
}

function standPunkte() {
  $("stand-punkte").textContent = zahl(punkte);
  $("stand-punkte-label").textContent = punkte === 1 ? "Punkt" : "Punkte";
}

/** Nachbar-Ortsteile: deren Grenze auf längerer Strecke an diese grenzt. */
const nachbarCache = new Map();
function nachbarn(ot) {
  if (nachbarCache.has(ot)) return nachbarCache.get(ot);
  const liste = [];
  for (const o of daten.ortsteile) {
    if (o === ot) continue;
    const luecke = Math.max(o.rahmen[0] - ot.rahmen[2], ot.rahmen[0] - o.rahmen[2],
      o.rahmen[1] - ot.rahmen[3], ot.rahmen[1] - o.rahmen[3]);
    if (luecke > 50) continue;
    // Wie viele Punkte entlang der Grenze von `ot` (alle 20 m) liegen (fast) auf der Grenze von `o`?
    // Ab 3 Treffern (≈ 60 m gemeinsame Grenze) zählt `o` als Nachbar – ein bloßes Eck nicht.
    let treffer = 0;
    for (const ring of ot.geom) {
      for (let i = 0; i < ring.length && treffer < 3; i += 2) {
        const j = (i + 2) % ring.length;
        const dx = ring[j] - ring[i], dy = ring[j + 1] - ring[i + 1];
        const n = Math.max(1, Math.round(Math.hypot(dx, dy) / 20));
        for (let k = 0; k < n && treffer < 3; k++) {
          const x = ring[i] + (dx * k) / n, y = ring[i + 1] + (dy * k) / n;
          if (abstandZuRahmen(x, y, o.rahmen) > 25) continue;
          if (naechsterPunkt(x, y, o.geom, true).d < 25) treffer++;
        }
      }
    }
    if (treffer >= 3) liste.push(o);
  }
  liste.sort((a, b) => a.name.localeCompare(b.name, "de"));
  nachbarCache.set(ot, liste);
  return liste;
}

/** Ortsteile, durch die eine Linie/Straße führt (in der Reihenfolge entlang der Strecke). */
function ortsteileEntlang(linie) {
  const gefunden = [];
  const zuege = [...linie.geom].sort((a, b) => b.length - a.length);
  for (const z of zuege) {
    for (let i = 0; i < z.length - 2; i += 2) {
      const dx = z[i + 2] - z[i], dy = z[i + 3] - z[i + 1];
      const schritte = Math.max(1, Math.round(Math.hypot(dx, dy) / 150));
      for (let k = 0; k < schritte; k++) {
        const ot = ortsteilBei(daten, z[i] + (dx * k) / schritte, z[i + 1] + (dy * k) / schritte);
        if (ot && !gefunden.includes(ot)) gefunden.push(ot);
      }
    }
  }
  return gefunden;
}

// ----------------------------------------------------------------- Ende
/** Alle Ergebnisse der Runde gleichzeitig auf der Karte (dazu die eingeblendeten Mitspieler). */
function uebersichtZeigen(zoomen = true) {
  karte.setzeMarkierung(null);
  karte.setzeUebersicht(ergebnisse.map((e, i) => ({
    nr: i + 1, typ: e.frage.typ, element: e.frage.el, klick: e.klick, naechster: e.naechster,
    richtig: e.richtig, teil: !e.richtig && e.punkte > 0,
  })));
  const andere = ergebnisse.flatMap((_, i) => andereFuerKarte(i));
  karte.setzeAndere(andere);
  if (!zoomen) return;
  // Ausschnitt mit allen Guesses: den eigenen und denen der eingeblendeten Mitspieler
  let r = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of andere) r = [Math.min(r[0], p.x), Math.min(r[1], p.y), Math.max(r[2], p.x), Math.max(r[3], p.y)];
  for (const e of ergebnisse) {
    for (const p of [e.klick, e.naechster]) {
      r = [Math.min(r[0], p.x), Math.min(r[1], p.y), Math.max(r[2], p.x), Math.max(r[3], p.y)];
    }
  }
  if (ergebnisse.length) karte.zeigeRahmen(r, true, 3000, 0);
  else karte.gesamtansicht();
}

/** Rangliste der Runde; die eigenen Punkte kommen aus den eigenen Ergebnissen (auch noch nicht bestätigte). */
function platzierung() {
  return rangliste(spieler.map((s) => (s.ich ? { ...s, punkte, beantwortet: ergebnisse.length } : s)));
}

function auswertungZeigen() {
  zustand = "ende";
  schreiben(ANSICHT, null);
  for (const id of ["kopf", "stand", "rueckmeldung", "start", "verlauf"]) $(id).hidden = true;
  $("ende").hidden = false;
  tippSetzen(null);
  document.body.classList.add("blatt-offen");
  karte.setzeHoverModus(null);
  aktiv = null;
  $("teilen").textContent = "Runde teilen";
  $("teilen-text").hidden = true;
  auswertungAktualisieren(false);
  rundenBlaetternZeigen();
  raenderSetzen();
  uebersichtZeigen();
  $("blatt").scrollTop = 0;
  $("teilen").focus({ preventScroll: true });
}

/** Titel, Rangliste, Fragenliste und Karte der Auswertung – auch live, wenn jemand antwortet. */
function auswertungAktualisieren(karteAuch = true) {
  const max = runde.length * PUNKTE.max;
  const quote = punkte / max;
  $("ende-titel").textContent =
    quote >= 0.9 ? "Leipzig-Profi" : quote >= 0.7 ? "Richtig stark" : quote >= 0.45 ? "Gut gemacht" : quote >= 0.20 ? "Ein guter Anfang" : "Versuch es nochmal";
  // Rundenname in eigener Zeile, damit der Umbruch nicht mitten im Punktestand landet
  const wo = rundeInfo.tag ? `Tagesrunde ${tagText(rundeInfo.tag)}\n` : "";
  const liste = platzierung();
  const platz = liste.length > 1 ? ` · Platz ${liste.find((s) => s.ich).platz} von ${liste.length}` : "";
  $("ende-text").textContent = `${wo}${zahl(punkte)} von ${zahl(max)} Punkten${platz}`;

  ranglisteFuellen(liste);
  endeListeFuellen();
  if (!karteAuch) return;
  if (document.body.classList.contains("karten-ansicht")) kartenAnsicht(ansichtNr, false);
  else if (aktiv !== null) markieren(aktiv, false);
  else uebersichtZeigen(false);
}

/** Fokus nach dem Neuaufbau einer Liste an dieselbe Stelle zurück. */
function mitFokus(liste, aufbauen) {
  const vorher = document.activeElement?.closest(`#${liste.id} li`)?.dataset.schluessel;
  aufbauen();
  if (vorher) liste.querySelector(`li[data-schluessel="${CSS.escape(vorher)}"] button`)?.focus({ preventScroll: true });
}

function ranglisteFuellen(liste) {
  const mehrere = liste.length > 1;
  $("mitspieler").hidden = !mehrere;
  if (!mehrere) return;
  mitFokus($("rangliste"), () => $("rangliste").replaceChildren(...liste.map((s) => {
    const li = element("li", `${s.ich ? "ich" : ""}${versteckt.has(s.id) ? " versteckt" : ""}`);
    li.dataset.schluessel = s.id;
    const zeile = element(s.ich ? "div" : "button", "zeile");
    // „Anna (Du)“ – ohne Server heißt man ohnehin „Du“
    const name = element("span", "name", s.ich && s.anzeige !== "Du" ? `${s.anzeige} (Du)` : s.anzeige);
    const fortschritt = `${s.beantwortet} von ${runde.length} Fragen`;
    const unter = s.ich ? "" : {
      denkt: `denkt gerade nach · ${fortschritt}`,
      schaut: "schaut sich die Auswertung an",
      geschlossen: `hat das Spiel geschlossen · ${fortschritt}`,
      pausiert: fortschritt,
      fertig: "",
    }[spielerStatus(s, runde.length)];
    if (!s.ich && s.anwesend) li.classList.add("anwesend");
    if (unter) name.append(element("small", "", unter));
    zeile.append(element("span", "platz", `${s.platz}.`), farbzeichen(s), name, element("span", "pkt", zahl(s.punkte)));
    if (!s.ich) {
      zeile.type = "button";
      zeile.setAttribute("aria-pressed", String(!versteckt.has(s.id)));
      zeile.title = versteckt.has(s.id) ? "Auf der Karte einblenden" : "Auf der Karte ausblenden";
      zeile.addEventListener("click", () => {
        if (versteckt.has(s.id)) versteckt.delete(s.id);
        else versteckt.add(s.id);
        versteckteMerken();
        auswertungAktualisieren();
      });
    }
    li.append(zeile);
    return li;
  })));
  $("rangliste-knoepfe").hidden = mitspieler().length < 2;
}

$("alle-zeigen").addEventListener("click", () => {
  versteckt.clear();
  versteckteMerken();
  auswertungAktualisieren();
});
$("nur-ich").addEventListener("click", () => {
  versteckt = new Set(mitspieler().map((s) => s.id));
  versteckteMerken();
  auswertungAktualisieren();
});

function endeListeFuellen() {
  const liste = $("ende-liste");
  mitFokus(liste, () => liste.replaceChildren(...ergebnisse.map((e, i) => {
    const li = element("li", e.richtig ? "ok" : e.punkte > 0 ? "teil" : "nein");
    li.dataset.schluessel = i;
    if (aktiv === i) li.classList.add("aktiv");
    const knopf = element("button");
    knopf.type = "button";
    const was = element("span", "was", e.frage.name);
    const alle = antwortenZu(i);
    let unter = e.richtig ? "Volltreffer" : `${e.entfernungText} daneben`;
    if (alle.length > 1) unter += ` · Platz ${1 + alle.filter((a) => a.punkte > e.punkte).length} von ${alle.length}`;
    was.append(element("small", "", unter));
    knopf.append(element("span", "nr", i + 1), was, element("span", "pkt", e.punkte));
    knopf.setAttribute("aria-expanded", String(aktiv === i));
    knopf.addEventListener("click", () => {
      if (handy.matches) return kartenAnsicht(i);
      aktiv = aktiv === i ? null : i;
      endeListeFuellen();
      if (aktiv === null) uebersichtZeigen();
      else markieren(i, true);
    });
    li.append(knopf);
    if (aktiv === i && alle.length > 1) li.append(vergleichListe(alle));
    return li;
  })));
}

/** Aufgeklappte Frage: alle Antworten im Vergleich. */
function vergleichListe(alle) {
  const ul = element("ul", "vergleich");
  for (const a of alle) {
    const li = element("li", versteckt.has(a.s.id) ? "versteckt" : "");
    li.append(
      farbzeichen(a.s),
      element("span", "name", a.s.ich ? "Du" : a.s.anzeige),
      element("span", "weg", a.punkte === PUNKTE.max ? "Volltreffer" : formatEntfernung(a.abstand)),
      element("span", "pkt", a.punkte),
    );
    ul.append(li);
  }
  return ul;
}

// ----------------------------------------------------------------- Auswertung auf der Karte (Handy)
// Eine Frage (i) oder alle (null) bildschirmfüllend auf der Karte; Zurück-Geste und -Knopf schließen.
let ansichtNr = null;
function kartenAnsicht(i, zoomen = true) {
  if (!document.body.classList.contains("karten-ansicht")) {
    history.pushState({ karte: true }, "");
    document.body.classList.add("karten-ansicht");
  }
  ansichtNr = i;
  const e = i === null ? null : ergebnisse[i];
  $("detail-titel").textContent = e ? `${i + 1}. ${e.frage.name}` : "Alle Fragen";
  $("detail-unter").textContent = !e ? `${zahl(punkte)} von ${zahl(runde.length * PUNKTE.max)} Punkten`
    : e.richtig ? "Volltreffer" : `${e.entfernungText} daneben`;
  $("detail-punkte").textContent = e ? e.punkte : "";
  $("detail-punkte").className = `detail-punkte ${!e ? "" : e.richtig ? "ok" : e.punkte > 0 ? "teil" : "nein"}`;
  if (e) chipsFuellen($("detail-andere"), i);
  else $("detail-andere").hidden = true;
  $("blaettern-stand").textContent = e ? `${i + 1} / ${ergebnisse.length}` : "Alle";
  $("blaettern-zurueck").disabled = i === null;
  $("blaettern-vor").disabled = i === ergebnisse.length - 1;
  raenderSetzen();
  if (e) markieren(i, zoomen);
  else uebersichtZeigen(zoomen);
}

function kartenAnsichtSchliessen() {
  if (!document.body.classList.contains("karten-ansicht")) return;
  document.body.classList.remove("karten-ansicht");
  raenderSetzen();
  if (zustand === "ende") uebersichtZeigen();
  if (ansichtNr !== null) $("ende-liste").children[ansichtNr]?.scrollIntoView({ block: "nearest" });
}

$("karte-zeigen").addEventListener("click", () => kartenAnsicht(null));
$("detail-zurueck").addEventListener("click", () => history.back());
window.addEventListener("popstate", () => {
  if (document.body.classList.contains("karten-ansicht")) return kartenAnsichtSchliessen();
  const st = history.state;
  if (st?.runde && rundeInfo?.code !== st.runde.code) rundeOeffnen(st.runde); // „Vor“ zurück in die Runde
  else if (st?.verlauf && zustand !== "verlauf" && karte) verlaufZeigen(true);
  else if (!st && zustand !== "start" && karte) startseiteZeigen(true, true);
});
$("blaettern-zurueck").addEventListener("click", () => kartenAnsicht(ansichtNr ? ansichtNr - 1 : null));
$("blaettern-vor").addEventListener("click", () => kartenAnsicht(ansichtNr === null ? 0 : ansichtNr + 1));

/** Ergebnis ohne Lösungen (nur Entfernung und Punkte je Frage) plus Link zur Runde. */
function teilText() {
  const max = runde.length * PUNKTE.max;
  const kopf = rundeInfo.tag ? `LeipzigGuessr · Tagesrunde vom ${tagText(rundeInfo.tag)}` : "LeipzigGuessr";
  const zeilen = ergebnisse.map((e, i) => {
    const farbe = e.richtig ? "🟩" : e.punkte > 0 ? "🟨" : "🟥";
    return `${farbe} ${i + 1}. ${e.richtig ? "Volltreffer" : e.entfernungText} · ${e.punkte} ${e.punkte === 1 ? "Punkt" : "Punkte"}`;
  });
  const liste = platzierung();
  const platz = liste.length > 1 ? ` · Platz ${liste.find((s) => s.ich).platz} von ${liste.length}` : "";
  const link = location.origin + location.pathname + linkSuche(rundeInfo);
  return [kopf, `${zahl(punkte)} von ${zahl(max)} Punkten${platz}`, "", ...zeilen, "", `Schaffst du mehr? ${link}`].join("\n");
}

let teilenZeit = null;
async function teilen() {
  const text = teilText();
  const knopf = $("teilen");
  const feld = $("teilen-text");
  feld.hidden = true;
  // Auf dem Handy das Teilen-Menü, sonst in die Zwischenablage
  if (navigator.share && matchMedia("(pointer: coarse)").matches) {
    try {
      await navigator.share({ text });
      return;
    } catch (e) {
      if (e.name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    knopf.textContent = "Kopiert";
    clearTimeout(teilenZeit);
    teilenZeit = setTimeout(() => (knopf.textContent = "Runde teilen"), 2500);
    return;
  } catch {}
  // Notlösung, wenn beides nicht geht: den Text zum Markieren und Kopieren zeigen
  feld.value = text;
  feld.hidden = false;
  feld.style.height = "auto";
  feld.style.height = `${feld.scrollHeight + 4}px`;
  feld.select();
}

// ----------------------------------------------------------------- Quellen
function quellenFuellen() {
  const ul = $("quellen-liste");
  ul.replaceChildren(...daten.meta.quellen.map((q) => {
    const li = document.createElement("li");
    li.textContent = q;
    return li;
  }));
  $("datenstand").textContent = daten.meta.datenstand || "unbekannt";
}
$("quellen-link").addEventListener("click", () => $("quellen").showModal());
