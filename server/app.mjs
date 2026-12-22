/*
 * HTTP-Server: liefert die Seite aus web/ aus und stellt die Mehrspieler-API bereit.
 *
 * Wer spielt, erkennt der Server an einem Token im Cookie (HttpOnly), je Gerät eine Sitzung. Namen
 * sind eindeutig; wer auf einem anderen Gerät denselben Namen eingibt, spielt als derselbe Spieler
 * weiter. Ein Kennwort gibt es bewusst nicht (gespielt wird im kleinen Kreis); nur die Rückfrage
 * beim ersten Besuch („Hat schon 12 Runden gespielt. Bist du das?“, `uebernehmen`) schützt davor,
 * aus Versehen jemand anderes zu werden. Runden werden beim
 * ersten Öffnen festgelegt (stabile Fragenschlüssel), Antworten wertet der Server mit derselben
 * Logik aus wie der Browser (web/js/spiel.js) – die Punkte in der Rangliste kommen also vom Server.
 * Antworten anderer sieht man nur für Fragen, die man selbst schon beantwortet hat.
 *
 *   GET  /api/ich                         → { ich: { id, name } | null }
 *   PUT  /api/ich   { name, uebernehmen? } → { ich }             (anlegen, umbenennen oder als
 *                                           vorhandener Spieler weiterspielen, siehe unten)
 *   GET  /api/meine-runden                → { runden: [...] }     (die letzten 20)
 *   GET  /api/meine-runden?alle=1         → { runden: [...] }     (der ganze Verlauf)
 *   POST /api/runden/:code                → { code, fragen: [Schlüssel | null], stand }   (beitreten)
 *   GET  /api/runden/:code/stand          → stand
 *   POST /api/runden/:code/antworten { nr, x, y, massstab } → { antwort, neu, stand }
 *   GET  /api/runden/:code/live           → Server-Sent Events "stand" bei jeder Änderung
 *   GET  /api/runden/:code/live?zuschauen=1  dasselbe, ohne als anwesend zu zählen (Startseite)
 *
 * Anwesend ist, wer die Runde mit mindestens einer Live-Verbindung offen hat. Wer sie schließt, gilt
 * erst nach einer kurzen Gnadenfrist als gegangen – Neuladen oder ein kurzer Netzaussetzer zählen nicht.
 */
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { brotliCompress, gzip, constants as zlib } from "node:zlib";
import { promisify } from "node:util";
import { join, extname, resolve, sep } from "node:path";
import { rundeAusCode, heute } from "../web/js/link.js";
import { neueRunde, frageSchluessel, frageAusSchluessel, frageVorhanden, auswerten } from "../web/js/spiel.js";
import { nameBereinigen } from "../web/js/spieler.js";

const COOKIE = "leipzig_spiel";
const COOKIE_DAUER = 60 * 60 * 24 * 365 * 5; // Sekunden
const KOERPER_MAX = 4096;
const PING_MS = 25_000;
const MASSSTAB = [1e-4, 6]; // Pixel pro Meter; 6 = ZOOM_MAX in karte.js
const NEUE_SPIELER_PRO_STUNDE = 20; // je IP-Adresse
const GNADENFRIST_MS = 6000;         // so lange gilt man nach dem Schließen noch als anwesend

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".gz": "application/gzip",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

// Textdateien gehen komprimiert über die Leitung (die Spieldaten sind schon gepackt)
const KOMPRIMIEREN = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".txt", ".webmanifest"]);
const br = promisify(brotliCompress), gz = promisify(gzip);

class Fehler extends Error {
  constructor(status, text) {
    super(text);
    this.status = status;
  }
}

const hash = (token) => createHash("sha256").update(token).digest("hex");

function cookies(req) {
  const aus = {};
  for (const teil of (req.headers.cookie || "").split(";")) {
    const i = teil.indexOf("=");
    if (i > 0) aus[teil.slice(0, i).trim()] = decodeURIComponent(teil.slice(i + 1).trim());
  }
  return aus;
}

function json(res, status, daten) {
  const text = JSON.stringify(daten);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(text),
  });
  res.end(text);
}

async function koerper(req) {
  if (!/^application\/json\b/i.test(req.headers["content-type"] || "")) throw new Fehler(415, "Erwartet JSON.");
  let laenge = 0;
  const teile = [];
  for await (const teil of req) {
    laenge += teil.length;
    if (laenge > KOERPER_MAX) throw new Fehler(413, "Anfrage zu groß.");
    teile.push(teil);
  }
  try {
    const d = JSON.parse(Buffer.concat(teile).toString("utf8") || "{}");
    if (d && typeof d === "object") return d;
  } catch {}
  throw new Fehler(400, "Ungültiges JSON.");
}

/**
 * @param {object} o
 * @param {object} o.daten           aufbereitete Spieldaten (web/js/daten.js: aufbereiten)
 * @param {import("./speicher.mjs").Speicher} o.speicher
 * @param {string} o.web             Verzeichnis mit index.html
 * @param {boolean} [o.vertraueProxy] X-Forwarded-For / -Proto auswerten (hinter Caddy/nginx)
 * @param {number} [o.gnadenfrist]    Millisekunden, die man nach dem Schließen noch als anwesend gilt
 * @param {(text: string) => void} [o.protokoll] bekommt eine Zeile, wenn jemand eine Runde öffnet,
 *   beendet oder verlässt (start.mjs schreibt sie in die Serverausgabe)
 */
export function spielServer({ daten, speicher, web, vertraueProxy = false, gnadenfrist = GNADENFRIST_MS, protokoll = () => {} }) {
  const webPfad = resolve(web);
  const abos = new Map(); // Rundencode → Set({ res, spieler })
  const rundenCache = new Map(); // Rundencode → { schluessel, fragen }
  const komprimiert = new Map(); // "Pfad br|gzip" → { etag, inhalt }
  const neuAnlagen = new Map(); // IP → [Zeitpunkte]
  // Anwesenheit, Schlüssel "Rundencode Spieler-ID"
  const verbindungen = new Map(); // → Zahl offener Live-Verbindungen
  const gehtGerade = new Map();   // → Timer der Gnadenfrist
  const verlassen = new Map();    // → Zeitpunkt, zu dem die letzte Verbindung endete
  const anwesend = (code, id) => verbindungen.has(`${code} ${id}`) || gehtGerade.has(`${code} ${id}`);
  const namen = new Map();        // → Name (für das Protokoll)

  /** Wer gerade eine Runde offen hat: [{ name, code }] */
  function aktive() {
    return [...new Set([...verbindungen.keys(), ...gehtGerade.keys()])].map((k) => ({
      name: namen.get(k) ?? "?", code: k.slice(0, k.indexOf(" ")),
    }));
  }
  /** Fortschritt eines Spielers in einer Runde, z. B. "3/10, 2140 Punkte" */
  function fortschritt(code, id) {
    const meine = speicher.antworten(code).filter((a) => a.spieler === id);
    const punkte = meine.reduce((summe, a) => summe + (a.punkte || 0), 0);
    return { beantwortet: meine.length, anzahl: runde(code).fragen.filter(Boolean).length, punkte };
  }
  function melde(text) {
    const n = aktive().length;
    protokoll(`${text} · gerade ${n === 1 ? "1 Spieler" : `${n} Spieler`} aktiv`);
  }

  // ------------------------------------------------------------ Spieler
  /** → { id, name, hash } der Sitzung oder null */
  function spielerVon(req) {
    const token = cookies(req)[COOKIE];
    if (!token) return null;
    const h = hash(token);
    const s = speicher.spielerMitToken(h);
    return s && { ...s, hash: h };
  }
  /** Neue Sitzung für dieses Gerät: Token ins Cookie, Hash in die Datenbank. → Hash */
  function sitzungStarten(req, res) {
    const token = randomBytes(32).toString("base64url");
    res.setHeader("Set-Cookie", `${COOKIE}=${token}; Path=/; Max-Age=${COOKIE_DAUER}; HttpOnly; SameSite=Lax${sicher(req) ? "; Secure" : ""}`);
    return hash(token);
  }
  /** Allen offenen Runden des Spielers den neuen Stand schicken (z. B. nach Umbenennen). */
  function rundenMelden(id) {
    for (const code of speicher.rundenVon(id)) if (abos.has(code)) melden(code);
  }
  function brauchtSpieler(req) {
    const s = spielerVon(req);
    if (!s) throw new Fehler(401, "Bitte zuerst einen Namen wählen.");
    return s;
  }
  function ip(req) {
    const weiter = vertraueProxy && req.headers["x-forwarded-for"];
    return weiter ? weiter.split(",")[0].trim() : req.socket.remoteAddress;
  }
  function sicher(req) {
    return req.socket.encrypted || (vertraueProxy && req.headers["x-forwarded-proto"] === "https");
  }
  /** Eigene Adresse ohne Pfad, z. B. "https://leipzig.example" (nur erlaubte Zeichen im Host). */
  function adresse(req) {
    const host = /^[a-z0-9.:[\]-]+$/i.test(req.headers.host || "") ? req.headers.host : "localhost";
    return `${sicher(req) ? "https" : "http"}://${host}`;
  }
  function neuerSpielerErlaubt(req) {
    const jetzt = Date.now();
    const liste = (neuAnlagen.get(ip(req)) || []).filter((t) => jetzt - t < 3600_000);
    if (liste.length >= NEUE_SPIELER_PRO_STUNDE) return false;
    liste.push(jetzt);
    neuAnlagen.set(ip(req), liste);
    return true;
  }

  // ------------------------------------------------------------ Runden
  /** Runde zum Code; legt sie beim ersten Öffnen fest, wenn `anlegen`. */
  function runde(code, anlegen = false) {
    if (rundenCache.has(code)) return rundenCache.get(code);
    const info = rundeAusCode(code);
    if (!info) throw new Fehler(404, "Diese Runde gibt es nicht.");
    let r = speicher.runde(code);
    if (!r) {
      if (!anlegen) throw new Fehler(404, "Diese Runde hat noch niemand gespielt.");
      // Tagesrunden erst ab ihrem Tag (einen Tag Spielraum für andere Zeitzonen)
      if (info.tag && info.tag > heute(new Date(Date.now() + 86400_000))) throw new Fehler(404, "Diese Tagesrunde gibt es noch nicht.");
      const fragen = neueRunde(daten, info.opt, code);
      r = speicher.rundeFestlegen(code, fragen.map(frageSchluessel), daten.meta?.datenstand);
    }
    const eintrag = { schluessel: r.fragen, fragen: r.fragen.map((k) => frageAusSchluessel(daten, k)) };
    if (rundenCache.size > 1000) rundenCache.clear();
    rundenCache.set(code, eintrag);
    return eintrag;
  }

  /** Spielstand der Runde aus Sicht von `betrachter` (Antworten anderer nur zu eigenen beantworteten Fragen). */
  function stand(code, betrachter, basis = standBasis(code)) {
    const meine = new Set(basis.antworten.filter((a) => a.spieler === betrachter).map((a) => a.nr));
    return {
      anzahl: basis.anzahl,
      spieler: basis.spieler.map((s) => ({ ...s, ich: s.id === betrachter })),
      antworten: basis.antworten.filter((a) => a.spieler === betrachter || meine.has(a.nr)),
    };
  }
  function standBasis(code) {
    // Noch nie geöffnete Runde (Startseite schaut zu): leer, ohne sie festzulegen
    if (!rundenCache.has(code) && !speicher.runde(code)) {
      const info = rundeAusCode(code);
      if (!info) throw new Fehler(404, "Diese Runde gibt es nicht.");
      return { anzahl: info.opt.fragen, spieler: [], antworten: [] };
    }
    return {
      anzahl: runde(code).fragen.filter(Boolean).length,
      spieler: speicher.teilnehmer(code).map((s) => ({
        ...s, anwesend: anwesend(code, s.id), verlassen: verlassen.get(`${code} ${s.id}`) ?? null,
      })),
      antworten: speicher.antworten(code),
    };
  }

  // ------------------------------------------------------------ Live
  function senden(abo, ereignis, daten) {
    abo.res.write(`event: ${ereignis}\ndata: ${JSON.stringify(daten)}\n\n`);
  }
  /** Schickt allen, die die Runde gerade offen haben, ihren neuen Stand. */
  function melden(code) {
    const liste = abos.get(code);
    if (!liste?.size) return;
    const basis = standBasis(code);
    for (const abo of liste) senden(abo, "stand", stand(code, abo.spieler, basis));
  }
  const ping = setInterval(() => {
    for (const liste of abos.values()) for (const abo of liste) abo.res.write(": ping\n\n");
  }, PING_MS);
  ping.unref();

  function live(req, res, code, spieler, zuschauer) {
    const basis = standBasis(code); // prüft den Code
    if (!zuschauer && !speicher.nimmtTeil(code, spieler.id)) throw new Fehler(403, "Erst der Runde beitreten.");
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no", // nginx: nicht puffern
    });
    res.write("retry: 3000\n\n");
    const abo = { res, spieler: spieler.id };
    if (!abos.has(code)) abos.set(code, new Set());
    abos.get(code).add(abo);
    const schluessel = `${code} ${spieler.id}`;
    let kommt = false;
    if (!zuschauer) {
      kommt = !anwesend(code, spieler.id);
      clearTimeout(gehtGerade.get(schluessel));
      gehtGerade.delete(schluessel);
      verlassen.delete(schluessel);
      verbindungen.set(schluessel, (verbindungen.get(schluessel) || 0) + 1);
      namen.set(schluessel, spieler.name);
      if (kommt) {
        const f = fortschritt(code, spieler.id);
        melde(`▶ ${spieler.name} spielt Runde ${code} (${f.beantwortet}/${f.anzahl} beantwortet)`);
      }
    }
    if (kommt) melden(code); // schickt allen (auch diesem Abo) den neuen Stand
    else senden(abo, "stand", stand(code, spieler.id, basis));
    req.on("close", () => {
      abos.get(code)?.delete(abo);
      if (!abos.get(code)?.size) abos.delete(code);
      if (zuschauer) return;
      const rest = verbindungen.get(schluessel) - 1;
      if (rest > 0) return verbindungen.set(schluessel, rest);
      verbindungen.delete(schluessel);
      // Erst nach der Gnadenfrist als gegangen melden – Neuladen soll nicht „hat geschlossen“ zeigen
      gehtGerade.set(schluessel, setTimeout(() => {
        gehtGerade.delete(schluessel);
        if (verbindungen.has(schluessel)) return;
        verlassen.set(schluessel, Date.now());
        const name = namen.get(schluessel);
        namen.delete(schluessel);
        const f = fortschritt(code, spieler.id);
        melde(`■ ${name} hat Runde ${code} geschlossen (${f.beantwortet}/${f.anzahl} beantwortet)`);
        melden(code);
      }, gnadenfrist).unref());
    });
  }

  // ------------------------------------------------------------ API
  async function api(req, res, pfad) {
    const m = req.method;
    if (pfad === "/api/ich") {
      if (m === "GET") {
        const s = spielerVon(req);
        if (s) speicher.gesehen(s.id, s.hash);
        return json(res, 200, { ich: s && { id: s.id, name: s.name } });
      }
      if (m === "PUT") {
        const eingabe = await koerper(req);
        const name = nameBereinigen(eingabe.name);
        if (!name) throw new Fehler(400, "Bitte einen Namen mit 1 bis 24 Zeichen wählen.");
        const s = spielerVon(req);
        const vorhanden = speicher.spielerMitName(name);

        // Den Namen gibt es schon (bei jemand anderem): nur nach Rückfrage als dieser Spieler weiterspielen
        if (vorhanden && vorhanden.id !== s?.id) {
          if (eingabe.uebernehmen !== true) {
            return json(res, 409, {
              fehler: `„${vorhanden.name}“ gibt es schon.`,
              vorhanden: { name: vorhanden.name, ...speicher.gespielt(vorhanden.id) },
            });
          }
          if (s) speicher.sitzungBeenden(s.hash);
          speicher.sitzungAnlegen(sitzungStarten(req, res), vorhanden.id);
          return json(res, 200, { ich: { id: vorhanden.id, name: vorhanden.name } });
        }
        // Umbenennen (auch nur Groß-/Kleinschreibung)
        if (s) {
          if (!speicher.spielerUmbenennen(s.id, name)) throw new Fehler(409, `„${name}“ ist gerade vergeben worden.`);
          rundenMelden(s.id);
          return json(res, 200, { ich: { id: s.id, name } });
        }
        // Neuer Spieler
        if (!neuerSpielerErlaubt(req)) throw new Fehler(429, "Zu viele neue Spieler. Bitte später nochmal versuchen.");
        const id = randomBytes(9).toString("base64url");
        if (!speicher.spielerAnlegen(id, sitzungStarten(req, res), name)) {
          res.removeHeader("Set-Cookie");
          throw new Fehler(409, `„${name}“ ist gerade vergeben worden.`);
        }
        return json(res, 201, { ich: { id, name } });
      }
      throw new Fehler(405, "Methode nicht erlaubt.");
    }

    if (pfad === "/api/meine-runden" && m === "GET") {
      const s = brauchtSpieler(req);
      const alle = new URL(req.url, "http://x").searchParams.get("alle") === "1";
      const runden = speicher.meineRunden(s.id, alle ? -1 : undefined).map((r) => ({
        ...r, fragen: r.fragen.filter((k) => frageVorhanden(daten, k)).length,
        // Namen der Mitspieler, die die Runde gerade offen haben
        anwesend: abos.has(r.code)
          ? speicher.teilnehmer(r.code).filter((t) => t.id !== s.id && anwesend(r.code, t.id)).map((t) => t.name)
          : [],
      }));
      return json(res, 200, { runden });
    }

    const r = pfad.match(/^\/api\/runden\/([a-z0-9-]{1,20})(?:\/(stand|antworten|live))?$/);
    if (!r) throw new Fehler(404, "Unbekannte Adresse.");
    const [, code, teil] = r;

    if (!teil && m === "POST") {
      const s = brauchtSpieler(req);
      const rd = runde(code, true);
      const neu = !speicher.nimmtTeil(code, s.id);
      speicher.beitreten(code, s.id);
      if (neu) melden(code);
      return json(res, 200, { code, fragen: rd.fragen.map((f, i) => f && rd.schluessel[i]), stand: stand(code, s.id) });
    }
    if (teil === "stand" && m === "GET") {
      const s = brauchtSpieler(req);
      return json(res, 200, stand(code, s.id));
    }
    if (teil === "live" && m === "GET") {
      const zuschauer = new URL(req.url, "http://x").searchParams.get("zuschauen") === "1";
      return live(req, res, code, brauchtSpieler(req), zuschauer);
    }
    if (teil === "antworten" && m === "POST") {
      const s = brauchtSpieler(req);
      const { nr, x, y, massstab } = await koerper(req);
      const rd = runde(code);
      const frage = Number.isInteger(nr) ? rd.fragen[nr] : null;
      if (!frage) throw new Fehler(400, "Diese Frage gibt es in der Runde nicht.");
      const rahmen = daten.meta.rahmen;
      if (![x, y, massstab].every(Number.isFinite) || x < rahmen[0] || x > rahmen[2] || y < rahmen[1] || y > rahmen[3]) {
        throw new Fehler(400, "Ungültige Antwort.");
      }
      speicher.beitreten(code, s.id);
      const s2 = Math.min(MASSSTAB[1], Math.max(MASSSTAB[0], massstab));
      const erg = auswerten(frage, x, y, s2);
      const neu = speicher.antwortSpeichern(code, s.id, {
        nr, x, y, massstab: s2, punkte: erg.punkte, abstand: erg.abstand, nx: erg.naechster.x, ny: erg.naechster.y,
      });
      if (neu) {
        melden(code);
        const f = fortschritt(code, s.id);
        if (f.beantwortet === f.anzahl) melde(`✓ ${s.name} hat Runde ${code} beendet (${f.punkte} Punkte)`);
      }
      // Gab es schon eine Antwort (zweiter Tab, doppelt gesendet), gilt die erste.
      return json(res, 200, { antwort: speicher.antwort(code, s.id, nr), neu, stand: stand(code, s.id) });
    }
    throw new Fehler(405, "Methode nicht erlaubt.");
  }

  // ------------------------------------------------------------ Dateien
  async function datei(req, res, pfad) {
    if (req.method !== "GET" && req.method !== "HEAD") throw new Fehler(405, "Methode nicht erlaubt.");
    let relativ;
    try {
      relativ = decodeURIComponent(pfad);
    } catch {
      throw new Fehler(400, "Ungültige Adresse.");
    }
    if (relativ.endsWith("/")) relativ += "index.html";
    const voll = resolve(join(webPfad, relativ));
    if (!voll.startsWith(webPfad + sep) || relativ.includes("\0")) throw new Fehler(404, "Nicht gefunden.");
    const info = await stat(voll).catch(() => null);
    if (!info?.isFile()) throw new Fehler(404, "Nicht gefunden.");
    const endung = extname(voll).toLowerCase();
    // index.html enthält für die Linkvorschau (Open Graph) die eigene Adresse – sie hängt am Host
    const seite = endung === ".html" ? (await readFile(voll, "utf8")).replaceAll("__ADRESSE__", adresse(req)) : null;
    const etag = `W/"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}${seite ? "-" + hash(seite).slice(0, 8) : ""}"`;
    const kopf = {
      "Content-Type": MIME[endung] || "application/octet-stream",
      // Schriften ändern sich nie; alles andere immer nachfragen, dank ETag meist nur 304
      "Cache-Control": endung === ".woff2" ? "public, max-age=31536000, immutable" : "no-cache",
      ETag: etag,
    };
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, kopf);
      return res.end();
    }
    const art = KOMPRIMIEREN.has(endung) && ["br", "gzip"].find((a) => new RegExp(`\\b${a}\\b`).test(req.headers["accept-encoding"] || ""));
    if (KOMPRIMIEREN.has(endung)) kopf.Vary = "Accept-Encoding";
    if (art) {
      const k = `${voll} ${art}`;
      let fertig = komprimiert.get(k);
      if (fertig?.etag !== etag) {
        const roh = seite ? Buffer.from(seite) : await readFile(voll);
        const inhalt = art === "br" ? await br(roh, { params: { [zlib.BROTLI_PARAM_QUALITY]: 9 } }) : await gz(roh);
        komprimiert.set(k, (fertig = { etag, inhalt }));
      }
      res.writeHead(200, { ...kopf, "Content-Encoding": art, "Content-Length": fertig.inhalt.length });
      return res.end(req.method === "HEAD" ? undefined : fertig.inhalt);
    }
    res.writeHead(200, { ...kopf, "Content-Length": seite ? Buffer.byteLength(seite) : info.size });
    if (req.method === "HEAD") return res.end();
    if (seite) return res.end(seite);
    createReadStream(voll).pipe(res);
  }

  // ------------------------------------------------------------ Server
  const server = createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    let pfad;
    try {
      pfad = new URL(req.url, "http://x").pathname;
    } catch {
      pfad = "/";
    }
    try {
      if (pfad.startsWith("/api/")) await api(req, res, pfad);
      else await datei(req, res, pfad);
    } catch (e) {
      const status = e instanceof Fehler ? e.status : 500;
      if (status === 500) console.error(e);
      if (res.headersSent) return res.end();
      if (pfad.startsWith("/api/")) json(res, status, { fehler: status === 500 ? "Interner Fehler." : e.message });
      else {
        res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(status === 500 ? "Interner Fehler." : e.message);
      }
    }
  });

  server.aktive = aktive;

  /** Beendet offene Live-Verbindungen (sonst wartet server.close() auf sie). */
  server.liveBeenden = () => {
    clearInterval(ping);
    for (const t of gehtGerade.values()) clearTimeout(t);
    for (const liste of abos.values()) for (const abo of liste) abo.res.end();
    abos.clear();
  };
  return server;
}
