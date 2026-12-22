/*
 * Verbindung zum Mehrspieler-Server – oder, wenn die Seite ohne Server läuft (z. B. mit
 * `python3 -m http.server`), ein lokaler Ersatz im Browser. Beide bieten dasselbe:
 *
 *   ich                      { id, name } oder null (Server: noch kein Name gewählt)
 *   nameSetzen(name, uebernehmen) → ich   (Fehler 409 mit `daten.vorhanden`: Name gibt es schon –
 *                            mit uebernehmen = true spielt man als dieser Spieler weiter)
 *   rundeOeffnen(info, daten) → { fragen: [Frage | null], stand }   (null: Frage gibt es nicht mehr)
 *   abgeben(code, antwort)   → { antwort, stand } oder null (wird nachgereicht)
 *   abonnieren(code, beiStand, beiVerbindung, { zuschauen }) → Funktion zum Abmelden
 *                            (zuschauen: ohne beizutreten und ohne als anwesend zu zählen)
 *   meineRunden(alle)        → [{ code, beitritt, zuletzt, beantwortet, punkte, spieler, platz, fragen, anwesend: [Namen] }]
 *                              neueste zuerst, ohne `alle` nur die letzten 20
 *                              (zuletzt: letzte eigene Antwort, sonst Beitritt)
 *
 * stand = { anzahl, spieler: [{ id, name, beitritt, beantwortet, punkte, ich, anwesend, verlassen }],
 *           antworten: [{ spieler, nr, x, y, punkte, abstand, nx, ny }] }
 */
import { neueRunde, frageSchluessel, frageAusSchluessel } from "./spiel.js";

const AUSSTEHEND = "leipzig-spiel-ausstehend"; // Antworten, die der Server noch nicht bestätigt hat
const LOKAL = "leipzig-spiel-runden";           // Runden im lokalen Modus
const LOKALE_RUNDEN_MAX = 500;

function lesen(schluessel, standard) {
  try {
    return JSON.parse(localStorage.getItem(schluessel)) ?? standard;
  } catch {
    return standard;
  }
}
function schreiben(schluessel, wert) {
  try {
    localStorage.setItem(schluessel, JSON.stringify(wert));
  } catch {}
}

/** Fragen zu gespeicherten Schlüsseln; jede Frage kennt ihre Nummer `nr` in der Runde. */
function fragenAus(daten, schluessel) {
  return schluessel.map((k, nr) => {
    const f = k && frageAusSchluessel(daten, k);
    if (f) f.nr = nr;
    return f || null;
  });
}

/**
 * Stellt fest, ob ein Mehrspieler-Server da ist. Ohne Server (404, keine JSON-Antwort) wird lokal gespielt.
 * Ist der Server da, aber gerade nicht erreichbar, ebenfalls – mit `hinweis` für die Oberfläche.
 */
export async function verbinden() {
  for (let versuch = 0; ; versuch++) {
    try {
      const r = await fetch("api/ich", { cache: "no-store", headers: { Accept: "application/json" } });
      const istJson = (r.headers.get("content-type") || "").includes("application/json");
      if (r.ok && istJson) return new ServerVerbindung((await r.json()).ich);
      if (r.status === 404 || !istJson) return new LokaleVerbindung();
      throw new Error(`HTTP ${r.status}`);
    } catch (e) {
      if (versuch >= 2) {
        console.warn("Mehrspieler-Server nicht erreichbar:", e);
        return new LokaleVerbindung("Der Server ist gerade nicht erreichbar. Du spielst ohne Mitspieler, deine Ergebnisse bleiben nur auf diesem Gerät.");
      }
      await new Promise((ok) => setTimeout(ok, 600 * (versuch + 1)));
    }
  }
}

class ServerVerbindung {
  constructor(ich) {
    this.modus = "server";
    this.ich = ich;
    this.ausstehend = lesen(AUSSTEHEND, []);
    this.beiAusstehend = null; // (Anzahl) – für den Hinweis „wird nachgereicht“
    this.wiederholung = null;
    addEventListener("online", () => this.nachreichen());
    if (this.ich && this.ausstehend.length) setTimeout(() => this.nachreichen(), 0);
  }

  async anfrage(methode, pfad, daten) {
    const r = await fetch(pfad, {
      method: methode,
      cache: "no-store",
      headers: daten ? { "Content-Type": "application/json", Accept: "application/json" } : { Accept: "application/json" },
      body: daten ? JSON.stringify(daten) : undefined,
    });
    const antwort = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(antwort.fehler || `Fehler ${r.status}`), { status: r.status, daten: antwort });
    return antwort;
  }

  async nameSetzen(name, uebernehmen = false) {
    // Noch ausstehende Antworten gehören dem bisherigen Spieler – vor einem Wechsel abschicken
    if (uebernehmen) await this.nachreichen();
    const { ich } = await this.anfrage("PUT", "api/ich", { name, uebernehmen });
    this.ich = ich;
    this.nachreichen();
    return ich;
  }

  async rundeOeffnen(info, daten) {
    const r = await this.anfrage("POST", `api/runden/${encodeURIComponent(info.code)}`);
    return { fragen: fragenAus(daten, r.fragen), stand: this.mitAusstehenden(info.code, r.stand) };
  }

  /** Noch nicht bestätigte eigene Antworten in den Stand übernehmen (sonst fehlen sie nach dem Neuladen). */
  mitAusstehenden(code, stand) {
    const ich = stand.spieler.find((s) => s.ich)?.id;
    const fehlend = this.ausstehend.filter((a) => a.code === code && !stand.antworten.some((b) => b.spieler === ich && b.nr === a.nr));
    if (!ich || !fehlend.length) return stand;
    return { ...stand, antworten: [...stand.antworten, ...fehlend.map(({ code: _, massstab: __, ...a }) => ({ ...a, spieler: ich }))] };
  }

  async abgeben(code, antwort) {
    this.ausstehend.push({ code, ...antwort });
    schreiben(AUSSTEHEND, this.ausstehend);
    const ergebnisse = await this.nachreichen();
    return ergebnisse.find((r) => r.code === code && r.antwort.nr === antwort.nr) || null;
  }

  /** Schickt alle ausstehenden Antworten; was am Netz scheitert, wird später nochmal versucht. */
  async nachreichen() {
    if (!this.ich) return []; // ohne Namen keine Anmeldung – Antworten warten
    if (this.sendet) return this.sendet;
    this.sendet = (async () => {
      const ergebnisse = [];
      clearTimeout(this.wiederholung);
      // Auch Antworten, die während des Sendens dazukommen, gehen in diesem Durchlauf mit.
      while (this.ausstehend.length) {
        const a = this.ausstehend[0];
        const { code, ...daten } = a;
        try {
          const r = await this.anfrage("POST", `api/runden/${encodeURIComponent(code)}/antworten`,
            { nr: daten.nr, x: daten.x, y: daten.y, massstab: daten.massstab });
          ergebnisse.push({ code, ...r });
        } catch (e) {
          // Netzfehler oder Server gerade weg: behalten und später nochmal versuchen
          if (!e.status || e.status >= 500 || e.status === 429) {
            this.wiederholung = setTimeout(() => this.nachreichen(), 5000);
            break;
          }
          console.warn("Antwort verworfen:", e.message, a);
        }
        this.ausstehend = this.ausstehend.filter((b) => b !== a);
        schreiben(AUSSTEHEND, this.ausstehend);
      }
      this.beiAusstehend?.(this.ausstehend.length);
      return ergebnisse;
    })();
    try {
      return await this.sendet;
    } finally {
      this.sendet = null;
    }
  }

  abonnieren(code, beiStand, beiVerbindung, { zuschauen = false } = {}) {
    const quelle = new EventSource(`api/runden/${encodeURIComponent(code)}/live${zuschauen ? "?zuschauen=1" : ""}`);
    quelle.addEventListener("stand", (ev) => beiStand(this.mitAusstehenden(code, JSON.parse(ev.data))));
    quelle.addEventListener("open", () => {
      beiVerbindung?.(true);
      if (this.ausstehend.length) this.nachreichen();
    });
    quelle.addEventListener("error", () => beiVerbindung?.(false));
    return () => quelle.close();
  }

  async meineRunden(alle = false) {
    return (await this.anfrage("GET", `api/meine-runden${alle ? "?alle=1" : ""}`)).runden;
  }
}

/** Ohne Server: Runden und Antworten im localStorage, nur ein Spieler. */
class LokaleVerbindung {
  constructor(hinweis = null) {
    this.modus = "lokal";
    this.hinweis = hinweis;
    this.ich = { id: "ich", name: "Du" };
  }

  async nameSetzen() {
    return this.ich;
  }

  runden() {
    return lesen(LOKAL, {});
  }

  stand(r, anzahl) {
    return {
      anzahl,
      spieler: [{
        id: this.ich.id, name: this.ich.name, beitritt: r.beitritt, ich: true,
        beantwortet: r.antworten.length, punkte: r.antworten.reduce((s, a) => s + a.punkte, 0),
      }],
      antworten: r.antworten.map((a) => ({ ...a, spieler: this.ich.id })),
    };
  }

  async rundeOeffnen(info, daten) {
    const alle = this.runden();
    let r = alle[info.code];
    if (!r) {
      r = { schluessel: neueRunde(daten, info.opt, info.code).map(frageSchluessel), beitritt: Date.now(), antworten: [] };
      alle[info.code] = r;
      // Nur die letzten Runden behalten
      const codes = Object.keys(alle).sort((a, b) => alle[b].beitritt - alle[a].beitritt);
      for (const c of codes.slice(LOKALE_RUNDEN_MAX)) delete alle[c];
      schreiben(LOKAL, alle);
    }
    const fragen = fragenAus(daten, r.schluessel);
    return { fragen, stand: this.stand(r, fragen.filter(Boolean).length) };
  }

  async abgeben(code, antwort) {
    const alle = this.runden();
    const r = alle[code];
    if (!r) return null;
    let a = r.antworten.find((b) => b.nr === antwort.nr);
    if (!a) {
      a = { nr: antwort.nr, x: antwort.x, y: antwort.y, punkte: antwort.punkte, abstand: antwort.abstand, nx: antwort.nx, ny: antwort.ny, zeit: Date.now() };
      r.antworten.push(a);
      schreiben(LOKAL, alle);
    }
    const anzahl = r.schluessel.filter(Boolean).length;
    return { antwort: { ...a, spieler: this.ich.id }, stand: this.stand(r, anzahl) };
  }

  abonnieren() {
    return () => {};
  }

  async meineRunden(alle = false) {
    return Object.entries(this.runden())
      .map(([code, r]) => ({
        code, beitritt: r.beitritt, beantwortet: r.antworten.length, spieler: 1, platz: 1, fragen: r.schluessel.length,
        zuletzt: Math.max(r.beitritt, ...r.antworten.map((a) => a.zeit || 0)),
        punkte: r.antworten.reduce((s, a) => s + a.punkte, 0),
      }))
      .sort((a, b) => b.beitritt - a.beitritt)
      .slice(0, alle ? undefined : 20);
  }
}
