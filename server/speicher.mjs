/*
 * Datenbank (SQLite über node:sqlite, ohne Abhängigkeiten).
 *
 * spieler     – wer spielt: öffentliche ID, Hash des geheimen Tokens (Cookie), Name
 * runden      – jede Runde mit den stabilen Schlüsseln ihrer Fragen, festgelegt beim ersten Öffnen
 * teilnahmen  – wer welche Runde wann begonnen hat
 * antworten   – je Spieler und Frage genau eine Antwort; die erste zählt
 */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS spieler (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  erstellt INTEGER NOT NULL,
  gesehen INTEGER NOT NULL
);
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
`;

export class Speicher {
  constructor(pfad) {
    if (pfad !== ":memory:") mkdirSync(dirname(pfad), { recursive: true });
    this.db = new DatabaseSync(pfad);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;");
    this.db.exec(SCHEMA);
    const q = (sql) => this.db.prepare(sql);
    this.sql = {
      spielerMitToken: q("SELECT id, name FROM spieler WHERE token_hash = ?"),
      spielerNeu: q("INSERT INTO spieler (id, token_hash, name, erstellt, gesehen) VALUES (?, ?, ?, ?, ?)"),
      spielerName: q("UPDATE spieler SET name = ? WHERE id = ?"),
      spielerGesehen: q("UPDATE spieler SET gesehen = ? WHERE id = ?"),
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
                        (SELECT COUNT(*) FROM teilnahmen u WHERE u.runde = t.runde) AS spieler
                      FROM teilnahmen t JOIN runden r ON r.code = t.runde
                      WHERE t.spieler = ? ORDER BY t.beitritt DESC LIMIT ?`),
      rundenVon: q("SELECT runde FROM teilnahmen WHERE spieler = ?"),
    };
  }

  spielerMitToken(hash) {
    return this.sql.spielerMitToken.get(hash) || null;
  }
  spielerAnlegen(id, hash, name) {
    const jetzt = Date.now();
    this.sql.spielerNeu.run(id, hash, name, jetzt, jetzt);
  }
  spielerUmbenennen(id, name) {
    this.sql.spielerName.run(name, id);
  }
  spielerGesehen(id) {
    this.sql.spielerGesehen.run(Date.now(), id);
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
  meineRunden(spieler, anzahl = 20) {
    return this.sql.meineRunden.all(spieler, anzahl).map((r) => ({
      code: r.code, beitritt: r.beitritt, beantwortet: r.beantwortet, punkte: r.punkte, spieler: r.spieler,
      fragen: JSON.parse(r.fragen),
    }));
  }

  schliessen() {
    this.db.close();
  }
}
