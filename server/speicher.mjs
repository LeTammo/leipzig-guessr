/*
 * Datenbank (SQLite über node:sqlite, ohne Abhängigkeiten).
 *
 * spieler     – wer spielt: öffentliche ID, Name (eindeutig, ohne Groß/Klein)
 * sitzungen   – Geräte: Hash des Tokens im Cookie → Spieler. Mit demselben Namen spielt man auf
 *               mehreren Geräten als derselbe Spieler.
 * runden      – jede Runde mit den stabilen Schlüsseln ihrer Fragen, festgelegt beim ersten Öffnen
 * teilnahmen  – wer welche Runde wann begonnen hat
 * antworten   – je Spieler und Frage genau eine Antwort; die erste zählt
 */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { nameSchluessel } from "../web/js/spieler.js";

const VERSION = 2; // PRAGMA user_version

const SCHEMA = `
CREATE TABLE IF NOT EXISTS spieler (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_schluessel TEXT NOT NULL UNIQUE,
  erstellt INTEGER NOT NULL,
  gesehen INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sitzungen (
  token_hash TEXT PRIMARY KEY,
  spieler TEXT NOT NULL REFERENCES spieler(id),
  erstellt INTEGER NOT NULL,
  gesehen INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sitzungen_je_spieler ON sitzungen(spieler);
CREATE TABLE IF NOT EXISTS runden (
  code TEXT PRIMARY KEY,
  fragen TEXT NOT NULL,
  datenstand TEXT,
  erstellt INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS teilnahmen (
  runde TEXT NOT NULL REFERENCES runden(code),
  spieler TEXT NOT NULL REFERENCES spieler(id),
  beitritt INTEGER NOT NULL,
  PRIMARY KEY (runde, spieler)
);
CREATE INDEX IF NOT EXISTS teilnahmen_je_spieler ON teilnahmen(spieler, beitritt);
CREATE TABLE IF NOT EXISTS antworten (
  runde TEXT NOT NULL,
  spieler TEXT NOT NULL,
  nr INTEGER NOT NULL,
  x REAL NOT NULL,
  y REAL NOT NULL,
  massstab REAL NOT NULL,
  punkte INTEGER NOT NULL,
  abstand REAL NOT NULL,
  nx REAL NOT NULL,
  ny REAL NOT NULL,
  zeit INTEGER NOT NULL,
  PRIMARY KEY (runde, spieler, nr),
  FOREIGN KEY (runde, spieler) REFERENCES teilnahmen(runde, spieler)
);
CREATE INDEX IF NOT EXISTS antworten_je_spieler ON antworten(spieler);
`;

export class Speicher {
  constructor(pfad) {
    if (pfad !== ":memory:") mkdirSync(dirname(pfad), { recursive: true });
    this.db = new DatabaseSync(pfad);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;");
    this.migrieren();
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
    this.db.exec(`PRAGMA user_version = ${VERSION};`);
    const q = (sql) => this.db.prepare(sql);
    this.sql = {
      spielerMitToken: q("SELECT s.id, s.name FROM sitzungen z JOIN spieler s ON s.id = z.spieler WHERE z.token_hash = ?"),
      spielerMitName: q("SELECT id, name FROM spieler WHERE name_schluessel = ?"),
      spielerNeu: q("INSERT INTO spieler (id, name, name_schluessel, erstellt, gesehen) VALUES (?, ?, ?, ?, ?)"),
      spielerName: q("UPDATE spieler SET name = ?, name_schluessel = ? WHERE id = ?"),
      spielerGesehen: q("UPDATE spieler SET gesehen = ? WHERE id = ?"),
      sitzungNeu: q("INSERT INTO sitzungen (token_hash, spieler, erstellt, gesehen) VALUES (?, ?, ?, ?)"),
      sitzungGesehen: q("UPDATE sitzungen SET gesehen = ? WHERE token_hash = ?"),
      sitzungEnde: q("DELETE FROM sitzungen WHERE token_hash = ?"),

      runde: q("SELECT code, fragen, datenstand FROM runden WHERE code = ?"),
      rundeNeu: q("INSERT OR IGNORE INTO runden (code, fragen, datenstand, erstellt) VALUES (?, ?, ?, ?)"),
      teilnahmeNeu: q("INSERT OR IGNORE INTO teilnahmen (runde, spieler, beitritt) VALUES (?, ?, ?)"),
      teilnahme: q("SELECT beitritt FROM teilnahmen WHERE runde = ? AND spieler = ?"),
      teilnehmer: q(`SELECT t.spieler AS id, s.name, t.beitritt,
                       COUNT(a.nr) AS beantwortet, COALESCE(SUM(a.punkte), 0) AS punkte, MAX(a.zeit) AS zuletzt
                     FROM teilnahmen t JOIN spieler s ON s.id = t.spieler
                     LEFT JOIN antworten a ON a.runde = t.runde AND a.spieler = t.spieler
                     WHERE t.runde = ? GROUP BY t.spieler ORDER BY t.beitritt, t.spieler`),
      antworten: q("SELECT spieler, nr, x, y, punkte, abstand, nx, ny FROM antworten WHERE runde = ? ORDER BY nr, zeit"),
      antwort: q("SELECT spieler, nr, x, y, punkte, abstand, nx, ny FROM antworten WHERE runde = ? AND spieler = ? AND nr = ?"),
      antwortNeu: q(`INSERT OR IGNORE INTO antworten (runde, spieler, nr, x, y, massstab, punkte, abstand, nx, ny, zeit)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
      meineRunden: q(`SELECT t.runde AS code, t.beitritt, r.fragen,
                        (SELECT COUNT(*) FROM antworten a WHERE a.runde = t.runde AND a.spieler = t.spieler) AS beantwortet,
                        (SELECT COALESCE(SUM(punkte), 0) FROM antworten a WHERE a.runde = t.runde AND a.spieler = t.spieler) AS punkte,
                        (SELECT COUNT(*) FROM teilnahmen u WHERE u.runde = t.runde) AS spieler,
                        (SELECT COUNT(*) FROM (SELECT SUM(punkte) AS p FROM antworten a WHERE a.runde = t.runde GROUP BY a.spieler)
                          WHERE p > (SELECT COALESCE(SUM(punkte), 0) FROM antworten a WHERE a.runde = t.runde AND a.spieler = t.spieler)) + 1 AS platz,
                        COALESCE((SELECT MAX(zeit) FROM antworten a WHERE a.runde = t.runde AND a.spieler = t.spieler), t.beitritt) AS zuletzt
                      FROM teilnahmen t JOIN runden r ON r.code = t.runde
                      WHERE t.spieler = ? ORDER BY t.beitritt DESC LIMIT ?`),
      rundenVon: q("SELECT runde FROM teilnahmen WHERE spieler = ?"),
      gespielt: q(`SELECT COUNT(DISTINCT runde) AS runden, MAX(zeit) AS zuletzt FROM antworten WHERE spieler = ?`),
    };
  }

  /**
   * Bis Version 1 gehörte zu jedem Spieler genau ein Token und Namen durften doppelt vorkommen.
   * Jetzt: Sitzungen in eigener Tabelle, Namen eindeutig (doppelte bekommen „(2)“ angehängt).
   */
  migrieren() {
    const version = this.db.prepare("PRAGMA user_version").get().user_version;
    const spalten = this.db.prepare("PRAGMA table_info(spieler)").all().map((c) => c.name);
    if (version >= 2 || !spalten.includes("token_hash")) return;
    const alt = this.db.prepare("SELECT id, token_hash, name, erstellt, gesehen FROM spieler ORDER BY erstellt").all();
    this.db.exec("PRAGMA foreign_keys = OFF; BEGIN;");
    try {
      // Neue Tabelle anlegen, umkopieren, alte löschen, neue umbenennen (so bleiben die Verweise
      // aus teilnahmen auf „spieler“ gültig – ein RENAME der alten Tabelle würde sie mitziehen).
      this.db.exec(`CREATE TABLE spieler_neu (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, name_schluessel TEXT NOT NULL UNIQUE,
        erstellt INTEGER NOT NULL, gesehen INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sitzungen (
        token_hash TEXT PRIMARY KEY, spieler TEXT NOT NULL REFERENCES spieler(id),
        erstellt INTEGER NOT NULL, gesehen INTEGER NOT NULL);`);
      const neu = this.db.prepare("INSERT INTO spieler_neu (id, name, name_schluessel, erstellt, gesehen) VALUES (?, ?, ?, ?, ?)");
      const sitzung = this.db.prepare("INSERT INTO sitzungen (token_hash, spieler, erstellt, gesehen) VALUES (?, ?, ?, ?)");
      const vergeben = new Set();
      for (const s of alt) {
        let name = s.name;
        for (let n = 2; vergeben.has(nameSchluessel(name)); n++) name = `${s.name.slice(0, 19)} (${n})`;
        vergeben.add(nameSchluessel(name));
        neu.run(s.id, name, nameSchluessel(name), s.erstellt, s.gesehen);
        sitzung.run(s.token_hash, s.id, s.erstellt, s.gesehen);
      }
      this.db.exec("DROP TABLE spieler; ALTER TABLE spieler_neu RENAME TO spieler; COMMIT;");
    } catch (e) {
      this.db.exec("ROLLBACK;");
      throw e;
    } finally {
      this.db.exec("PRAGMA foreign_keys = ON;");
    }
  }

  /** → { id, name } der Sitzung oder null */
  spielerMitToken(hash) {
    const s = this.sql.spielerMitToken.get(hash);
    return s ? { id: s.id, name: s.name } : null;
  }
  /** → { id, name } oder null */
  spielerMitName(name) {
    return this.sql.spielerMitName.get(nameSchluessel(name)) || null;
  }
  /** Legt einen Spieler samt erster Sitzung an. → false, wenn der Name schon vergeben ist. */
  spielerAnlegen(id, hash, name) {
    const jetzt = Date.now();
    try {
      this.db.exec("BEGIN");
      this.sql.spielerNeu.run(id, name, nameSchluessel(name), jetzt, jetzt);
      this.sql.sitzungNeu.run(hash, id, jetzt, jetzt);
      this.db.exec("COMMIT");
      return true;
    } catch (e) {
      this.db.exec("ROLLBACK");
      if (/UNIQUE/.test(e.message)) return false;
      throw e;
    }
  }
  /** → false, wenn der Name schon jemand anderem gehört. */
  spielerUmbenennen(id, name) {
    try {
      this.sql.spielerName.run(name, nameSchluessel(name), id);
      return true;
    } catch (e) {
      if (/UNIQUE/.test(e.message)) return false;
      throw e;
    }
  }
  sitzungAnlegen(hash, spieler) {
    const jetzt = Date.now();
    this.sql.sitzungNeu.run(hash, spieler, jetzt, jetzt);
  }
  sitzungBeenden(hash) {
    this.sql.sitzungEnde.run(hash);
  }
  gesehen(id, hash) {
    const jetzt = Date.now();
    this.sql.spielerGesehen.run(jetzt, id);
    this.sql.sitzungGesehen.run(jetzt, hash);
  }
  /** → { runden, zuletzt }: in wie vielen Runden der Spieler schon geantwortet hat, und wann zuletzt */
  gespielt(id) {
    const g = this.sql.gespielt.get(id);
    return { runden: g.runden, zuletzt: g.zuletzt ?? null };
  }
  /** Codes aller Runden, an denen der Spieler teilnimmt. */
  rundenVon(id) {
    return this.sql.rundenVon.all(id).map((r) => r.runde);
  }

  /** → { code, fragen: [Schlüssel], datenstand } oder null */
  runde(code) {
    const r = this.sql.runde.get(code);
    return r ? { code: r.code, fragen: JSON.parse(r.fragen), datenstand: r.datenstand } : null;
  }
  /** Legt die Runde an, falls es sie noch nicht gibt (die zuerst gespeicherten Fragen bleiben). */
  rundeFestlegen(code, fragen, datenstand) {
    this.sql.rundeNeu.run(code, JSON.stringify(fragen), datenstand ?? null, Date.now());
    return this.runde(code);
  }
  beitreten(code, spieler) {
    this.sql.teilnahmeNeu.run(code, spieler, Date.now());
  }
  nimmtTeil(code, spieler) {
    return !!this.sql.teilnahme.get(code, spieler);
  }
  teilnehmer(code) {
    return this.sql.teilnehmer.all(code).map((t) => ({ ...t }));
  }
  antworten(code) {
    return this.sql.antworten.all(code).map((a) => ({ ...a }));
  }
  antwort(code, spieler, nr) {
    const a = this.sql.antwort.get(code, spieler, nr);
    return a ? { ...a } : null;
  }
  /** Speichert eine Antwort, wenn es für diese Frage noch keine gibt. → true, wenn neu gespeichert. */
  antwortSpeichern(code, spieler, a) {
    const r = this.sql.antwortNeu.run(code, spieler, a.nr, a.x, a.y, a.massstab, a.punkte, a.abstand, a.nx, a.ny, Date.now());
    return r.changes > 0;
  }
  /** Runden des Spielers, neueste zuerst; anzahl = -1: alle. */
  meineRunden(spieler, anzahl = 20) {
    return this.sql.meineRunden.all(spieler, anzahl).map((r) => ({
      code: r.code, beitritt: r.beitritt, zuletzt: r.zuletzt, beantwortet: r.beantwortet, punkte: r.punkte, spieler: r.spieler, platz: r.platz,
      fragen: JSON.parse(r.fragen),
    }));
  }

  schliessen() {
    this.db.close();
  }
}
