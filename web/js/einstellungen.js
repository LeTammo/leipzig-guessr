/*
 * Einstellungen laden, im Browser speichern und mit den Formularen verbinden.
 * Ohne localStorage (z. B. privater Modus) gelten die Voreinstellungen aus config.js.
 */
import { STANDARD } from "./config.js";
import { gueltigerBereich } from "./laenge.js";

const SPEICHER = "leipzig-spiel-einstellungen";

function kopie(o) {
  return JSON.parse(JSON.stringify(o));
}

export function ladeEinstellungen() {
  const e = kopie(STANDARD);
  try {
    const gespeichert = JSON.parse(localStorage.getItem(SPEICHER) || "{}");
    for (const k of Object.keys(e)) {
      if (!(k in gespeichert)) continue;
      if (k === "typen") Object.assign(e.typen, gespeichert.typen);
      else if (k === "nahverkehr") {
        for (const a of Object.keys(e.nahverkehr)) e.nahverkehr[a] = gespeichert.nahverkehr?.[a] !== false;
      } else if (k === "laengen") {
        for (const t of Object.keys(e.laengen)) if (gueltigerBereich(t, gespeichert.laengen?.[t])) e.laengen[t] = gespeichert.laengen[t];
      }
      else e[k] = gespeichert[k];
    }
  } catch {}
  if (!Object.values(e.typen).some(Boolean)) e.typen = kopie(STANDARD.typen);
  if (!Object.values(e.nahverkehr).some(Boolean)) e.nahverkehr = kopie(STANDARD.nahverkehr);
  return e;
}

export function speichere(e) {
  try {
    localStorage.setItem(SPEICHER, JSON.stringify(e));
  } catch {}
}

/**
 * Verbindet ein Formular mit `e`: Feldname = Schlüssel in `e`, Fragetypen heißen "typ-…".
 * `beiAenderung(e)` läuft nach jeder Änderung.
 */
export function verbindeFormular(form, e, beiAenderung) {
  const inFormular = () => {
    for (const feld of form.elements) {
      if (!feld.name) continue;
      if (feld.name.startsWith("typ-")) feld.checked = !!e.typen[feld.name.slice(4)];
      else if (feld.type === "checkbox") feld.checked = !!e[feld.name];
      else if (feld.type === "range") {
        feld.value = e[feld.name];
        feld.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
  };

  form.addEventListener("change", (ev) => {
    const feld = ev.target;
    if (!feld.name) return; // z. B. die Längenregler, siehe main.js
    if (feld.name.startsWith("typ-")) {
      e.typen[feld.name.slice(4)] = feld.checked;
      // mindestens ein Fragetyp bleibt
      if (!Object.values(e.typen).some(Boolean)) {
        e.typen[feld.name.slice(4)] = true;
        feld.checked = true;
      }
    } else if (feld.type === "checkbox") {
      e[feld.name] = feld.checked;
    } else if (feld.type === "range") {
      e[feld.name] = Number(feld.value);
    }
    speichere(e);
    beiAenderung(e);
  });

  form.addEventListener("input", (ev) => {
    const feld = ev.target;
    if (feld.type !== "range" || !feld.name) return;
    const anzeige = form.querySelector("output");
    if (anzeige) anzeige.textContent = feld.value;
  });

  inFormular();
}

/** Merkt sich, ob das Ebenen-Menü offen ist. */
export function ebenenOffen(wert) {
  try {
    if (wert === undefined) return localStorage.getItem(SPEICHER + "-ebenen") === "1";
    localStorage.setItem(SPEICHER + "-ebenen", wert ? "1" : "0");
  } catch {
    return false;
  }
  return wert;
}
