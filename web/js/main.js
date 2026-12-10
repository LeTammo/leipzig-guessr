import { STARTTEXT, PUNKTE, FRAGETYPEN } from "./config.js";
import { ladeDaten } from "./daten.js";
import { Karte } from "./karte.js";
import { neueRunde, zufallsRunde, merkeRunde, auswerten, ortsteilBei, strasseBei } from "./spiel.js";
import { rundeAusLink, linkSuche, tagesrunde, tagText } from "./link.js";
import { naechsterPunkt, abstandZuRahmen, punktInRingen } from "./geometrie.js";
import { ladeEinstellungen, verbindeFormular, ebenenOffen } from "./einstellungen.js";

const $ = (id) => document.getElementById(id);
const zahl = (n) => n.toLocaleString("de-DE");

let daten, karte;
const einst = ladeEinstellungen();
let runde = [];
let rundeInfo = null;  // { code, opt, tag? } – daraus entsteht der Link
// Runde aus der Adresse (geteilter Link oder Tagesrunde): startet ohne Startseite direkt nach dem Laden
const ausLink = rundeAusLink(location.search);
if (ausLink) {
  document.body.classList.remove("blatt-offen");
  $("kopf").hidden = false;
}
/** Ladefortschritt bzw. Fehler – auf der Startseite oder bei direktem Start im Fragekopf. */
function ladeText(text, fehler = false) {
  const ziel = ausLink ? $("frage-text") : $("lade-status");
  ziel.textContent = text;
  ziel.classList.toggle("fehler", fehler);
}
let ergebnisse = [];   // je Frage: { frage, richtig, punkte, abstand, klick, naechster, entfernungText }
let nr = 0;
let punkte = 0;
let zustand = "laden"; // laden | start | frage | antwort | ende
let tipp = null;       // gesetzt, aber noch nicht abgegeben: { x, y, massstab }

// ----------------------------------------------------------------- Start
$("start-text").textContent = STARTTEXT;

$("fragetypen-liste").replaceChildren(...FRAGETYPEN.map((ft) => {
  const label = document.createElement("label");
  const input = document.createElement("input");
  input.type = "checkbox";
  input.name = `typ-${ft.schluessel}`;
  const span = document.createElement("span");
  span.textContent = ft.name;
  label.append(input, span);
  return label;
}));
verbindeFormular($("rundenwahl"), einst, einstellungenGeaendert);
$("rundenwahl").addEventListener("submit", (ev) => ev.preventDefault());

// Handy-Ansicht: gleiche Bedingung wie der Handy-Abschnitt in style.css
const handy = matchMedia("(max-width: 700px), (max-height: 500px) and (pointer: coarse)");

verbindeFormular($("ebenen-liste"), einst, einstellungenGeaendert);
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
    daten = await ladeDaten((anteil) => ladeText(`Karte wird geladen … ${Math.round(anteil * 100)} %`));
    karte = new Karte($("karte"), daten);
    karte.beiKlick = klick;
    einstellungenGeaendert();
    raenderSetzen();
    karte.gesamtansicht(false);
    ladeText("");
    $("los").disabled = false;
    $("eigene").disabled = false;
    quellenFuellen();
    if (ausLink) {
      rundeStarten(ausLink);
    } else {
      $("los").focus();
      zustand = "start";
      karte.setzeHoverModus({ typ: "alles" });
    }
  } catch (e) {
    console.error(e);
    ladeText("Die Kartendaten konnten nicht geladen werden.", true);
  }
})();

$("los").addEventListener("click", () => rundeStarten(tagesrunde()));
$("eigene").addEventListener("click", eigeneRunde);
$("nochmal").addEventListener("click", startseiteZeigen);
$("teilen").addEventListener("click", teilen);
$("weiter").addEventListener("click", weiter);
$("abgeben").addEventListener("click", abgeben);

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

// ----------------------------------------------------------------- Runde
function eigeneRunde() {
  const opt = { fragen: einst.fragen, typen: { ...einst.typen } };
  const { code, fragen } = zufallsRunde(daten, opt);
  rundeStarten({ code, opt }, fragen);
}

/** info = { code, opt, tag? }; fragen nur, wenn schon zusammengestellt. */
function rundeStarten(info, fragen = neueRunde(daten, info.opt, info.code)) {
  rundeInfo = info;
  runde = fragen;
  merkeRunde(runde);
  history.replaceState(null, "", location.pathname + linkSuche(info));
  ergebnisse = [];
  nr = 0;
  punkte = 0;
  document.body.classList.remove("blatt-offen");
  karte.setzeUebersicht(null);
  $("kopf").hidden = false;
  $("stand").hidden = false;
  $("stand-gesamt").textContent = runde.length;
  frageZeigen();
}

function frageZeigen() {
  const f = runde[nr];
  zustand = "frage";
  $("frage-text").textContent = f.text;
  $("stand-frage").textContent = nr + 1;
  standPunkte();
  $("fortschritt-balken").style.width = `${(nr / runde.length) * 100}%`;
  $("rueckmeldung").hidden = true;
  tippSetzen(null);
  karte.setzeMarkierung(null);
  karte.setzeHoverModus({ typ: f.typ, kategorie: f.el.kategorie, sbahn: !!f.el.sbahn });
  raenderSetzen();
  karte.gesamtansicht();
}

/** Ein Klick setzt nur den Tipp; erst „Antwort abgeben“ wertet ihn aus. */
function klick(x, y) {
  if (zustand !== "frage") return;
  // Der Maßstab beim Setzen bestimmt die Toleranz – späteres Herauszoomen vergrößert sie nicht.
  tippSetzen({ x, y, massstab: karte.massstab });
  navigator.vibrate?.(8);
}

function tippSetzen(t) {
  tipp = t;
  karte?.setzeTipp(t && { x: t.x, y: t.y });
  $("tipp").hidden = !t;
}

function abgeben() {
  if (zustand !== "frage" || !tipp) return;
  const { x, y, massstab } = tipp;
  tippSetzen(null);
  zustand = "antwort";
  const f = runde[nr];
  const erg = auswerten(f, x, y, massstab);
  karte.setzeHoverModus(null);
  punkte += erg.punkte;
  ergebnisse.push({ frage: f, ...erg, klick: { x, y } });

  rueckmeldungZeigen(f, erg, x, y);
  markieren(ergebnisse.length - 1, !erg.richtig);
  standPunkte();
  $("fortschritt-balken").style.width = `${((nr + 1) / runde.length) * 100}%`;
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
  if (zoomen) {
    // Ausschnitt mit Klick und Lösung: Klick, nächster Punkt der Lösung und Beschriftung.
    // Flächen (Ortsteil, Park, See …) kommen ganz dazu; bei Linien (Straße, Fluss, Bahnlinie)
    // nur der Abschnitt beim Klick – sonst würde bei langen Linien der Klick zu klein.
    const pkte = [e.klick, e.naechster, labelPunkt];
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

function rueckmeldungZeigen(f, erg, x, y) {
  const box = $("rueckmeldung");
  const art = erg.richtig ? "richtig" : erg.punkte > 0 ? "teil" : "falsch";
  box.classList.remove("richtig", "teil", "falsch");
  box.classList.add(art);
  $("rm-titel").textContent =
    art === "richtig" ? "Treffer"
      : art === "teil" && erg.punkte >= 40 ? `Knapp vorbei, ${erg.entfernungText} daneben`
        : `${erg.entfernungText} daneben`;
  $("rm-punkte").textContent = `+${erg.punkte}`;

  $("rm-klick").textContent = erg.richtig ? "" : beschreibeKlick(x, y, f);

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

  $("weiter").textContent = nr + 1 < runde.length ? "Nächste Frage" : "Zur Auswertung";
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

function weiter() {
  if (zustand !== "antwort") return;
  nr++;
  if (nr < runde.length) frageZeigen();
  else auswertungZeigen();
}

// ----------------------------------------------------------------- Ende
/** Alle Ergebnisse der Runde gleichzeitig auf der Karte. */
function uebersichtZeigen() {
  karte.setzeMarkierung(null);
  karte.setzeUebersicht(ergebnisse.map((e, i) => ({
    nr: i + 1, typ: e.frage.typ, element: e.frage.el, klick: e.klick, naechster: e.naechster,
    richtig: e.richtig, teil: !e.richtig && e.punkte > 0,
  })));
  let r = [Infinity, Infinity, -Infinity, -Infinity];
  for (const e of ergebnisse) {
    for (const p of [e.klick, e.naechster]) {
      r = [Math.min(r[0], p.x), Math.min(r[1], p.y), Math.max(r[2], p.x), Math.max(r[3], p.y)];
    }
  }
  if (ergebnisse.length) karte.zeigeRahmen(r, true, 3000, 0);
  else karte.gesamtansicht();
}

function auswertungZeigen() {
  zustand = "ende";
  $("kopf").hidden = true;
  $("stand").hidden = true;
  $("rueckmeldung").hidden = true;
  $("start").hidden = true;
  $("ende").hidden = false;
  document.body.classList.add("blatt-offen");
  karte.setzeMarkierung(null);
  raenderSetzen();
  uebersichtZeigen();

  const n = runde.length;
  const max = n * PUNKTE.max;
  const quote = punkte / max;
  const treffer = ergebnisse.filter((e) => e.richtig).length;
  $("ende-titel").textContent =
    quote >= 0.9 ? "Leipzig-Profi" : quote >= 0.7 ? "Richtig stark" : quote >= 0.45 ? "Gut gemacht" : quote >= 0.20 ? "Ein guter Anfang" : "Versuch es nochmal";
  const wo = rundeInfo.tag ? `Tagesrunde ${tagText(rundeInfo.tag)}: ` : "";
  $("ende-text").textContent = `${wo}${zahl(punkte)} von ${zahl(max)} Punkten`;
  $("teilen").textContent = "Runde teilen";
  $("teilen-text").hidden = true;

  const liste = $("ende-liste");
  liste.replaceChildren();
  ergebnisse.forEach((e, i) => {
    const li = document.createElement("li");
    li.className = e.richtig ? "ok" : e.punkte > 0 ? "teil" : "nein";
    const knopf = document.createElement("button");
    knopf.type = "button";
    const nrEl = document.createElement("span");
    nrEl.className = "nr";
    nrEl.textContent = i + 1;
    const was = document.createElement("span");
    was.className = "was";
    was.textContent = e.frage.name;
    const unter = document.createElement("small");
    unter.textContent = e.richtig ? e.frage.art : `${e.frage.art}, ${e.entfernungText} daneben`;
    was.append(unter);
    const pkt = document.createElement("span");
    pkt.className = "pkt";
    pkt.textContent = e.punkte;
    knopf.append(nrEl, was, pkt);
    knopf.addEventListener("click", () => {
      if (handy.matches) {
        kartenAnsicht(i);
        return;
      }
      if (li.classList.contains("aktiv")) {
        li.classList.remove("aktiv");
        uebersichtZeigen();
        return;
      }
      for (const x of liste.children) x.classList.toggle("aktiv", x === li);
      markieren(i, true);
    });
    li.append(knopf);
    liste.append(li);
  });
  $("blatt").scrollTop = 0;
  $("teilen").focus({ preventScroll: true });
}

// ----------------------------------------------------------------- Auswertung auf der Karte (Handy)
// Eine Frage (i) oder alle (null) bildschirmfüllend auf der Karte; Zurück-Geste und -Knopf schließen.
let ansichtNr = null;
function kartenAnsicht(i) {
  if (!document.body.classList.contains("karten-ansicht")) {
    history.pushState({ karte: true }, "");
    document.body.classList.add("karten-ansicht");
  }
  ansichtNr = i;
  const e = i === null ? null : ergebnisse[i];
  $("detail-titel").textContent = e ? `${i + 1}. ${e.frage.name}` : "Alle Fragen";
  $("detail-unter").textContent = !e ? `${zahl(punkte)} von ${zahl(runde.length * PUNKTE.max)} Punkten`
    : e.richtig ? e.frage.art : `${e.frage.art}, ${e.entfernungText} daneben`;
  $("detail-punkte").textContent = e ? e.punkte : "";
  $("detail-punkte").className = `detail-punkte ${!e ? "" : e.richtig ? "ok" : e.punkte > 0 ? "teil" : "nein"}`;
  $("blaettern-stand").textContent = e ? `${i + 1} / ${ergebnisse.length}` : "Alle";
  $("blaettern-zurueck").disabled = i === null;
  $("blaettern-vor").disabled = i === ergebnisse.length - 1;
  raenderSetzen();
  if (e) markieren(i, true);
  else uebersichtZeigen();
}

function kartenAnsichtSchliessen() {
  if (!document.body.classList.contains("karten-ansicht")) return;
  document.body.classList.remove("karten-ansicht");
  raenderSetzen();
  uebersichtZeigen();
  if (ansichtNr !== null) $("ende-liste").children[ansichtNr]?.scrollIntoView({ block: "nearest" });
}

$("karte-zeigen").addEventListener("click", () => kartenAnsicht(null));
$("detail-zurueck").addEventListener("click", () => history.back());
window.addEventListener("popstate", kartenAnsichtSchliessen);
$("blaettern-zurueck").addEventListener("click", () => kartenAnsicht(ansichtNr ? ansichtNr - 1 : null));
$("blaettern-vor").addEventListener("click", () => kartenAnsicht(ansichtNr === null ? 0 : ansichtNr + 1));

/** Zurück zur Startseite (Tagesrunde oder eigene Runde wählen). */
function startseiteZeigen() {
  zustand = "start";
  history.replaceState(null, "", location.pathname);
  $("ende").hidden = true;
  $("start").hidden = false;
  $("blatt").scrollTop = 0;
  karte.setzeUebersicht(null);
  karte.setzeMarkierung(null);
  karte.setzeHoverModus({ typ: "alles" });
  raenderSetzen();
  karte.gesamtansicht();
  $("los").focus({ preventScroll: true });
}

/** Ergebnis ohne Lösungen (nur Entfernung und Punkte je Frage) plus Link zur Runde. */
function teilText() {
  const max = runde.length * PUNKTE.max;
  const kopf = rundeInfo.tag ? `Leipzig-Spiel · Tagesrunde vom ${tagText(rundeInfo.tag)}` : "Leipzig-Spiel";
  const zeilen = ergebnisse.map((e, i) => {
    const farbe = e.richtig ? "🟩" : e.punkte > 0 ? "🟨" : "🟥";
    return `${farbe} ${i + 1}. ${e.richtig ? "Treffer" : e.entfernungText} · ${e.punkte}`;
  });
  const link = location.origin + location.pathname + linkSuche(rundeInfo);
  return [kopf, `${zahl(punkte)} von ${zahl(max)} Punkten`, "", ...zeilen, "", `Schaffst du mehr? ${link}`].join("\n");
}

async function teilen() {
  const text = teilText();
  const knopf = $("teilen");
  const feld = $("teilen-text");
  feld.value = text;
  feld.hidden = false;
  feld.style.height = "auto";
  feld.style.height = `${feld.scrollHeight + 4}px`;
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
    knopf.textContent = "Kopiert – jetzt einfügen und teilen";
  } catch {
    feld.select();
  }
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
