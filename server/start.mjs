/*
 * Startet das Leipzig-Spiel mit Mehrspieler-Server.
 *
 *   npm start                        (= node --disable-warning=ExperimentalWarning server/start.mjs)
 *   npm start -- --port 9000 --host 0.0.0.0
 *
 * Optionen (Kommandozeile oder Umgebungsvariable; die Kommandozeile gewinnt):
 *   --port 8000           PORT=8000           Port
 *   --host 127.0.0.1      HOST=127.0.0.1      Adresse (0.0.0.0 für Zugriff aus dem Netz)
 *   --db var/spiel.db     DB=var/spiel.db     SQLite-Datei
 *   --proxy               PROXY=1             hinter einem Reverse Proxy (Caddy, nginx): X-Forwarded-For/-Proto auswerten
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { aufbereiten } from "../web/js/daten.js";
import { Speicher } from "./speicher.mjs";
import { spielServer } from "./app.mjs";

const wurzel = fileURLToPath(new URL("..", import.meta.url));
const web = `${wurzel}web`;
let optionen;
try {
  optionen = parseArgs({
    options: {
      port: { type: "string" },
      host: { type: "string" },
      db: { type: "string" },
      proxy: { type: "boolean" },
      hilfe: { type: "boolean", short: "h" },
    },
  }).values;
} catch (e) {
  console.error(`${e.message}\nAufruf: npm start -- [--port 8000] [--host 127.0.0.1] [--db var/spiel.db] [--proxy]`);
  process.exit(2);
}
if (optionen.hilfe) {
  console.log("Aufruf: npm start -- [--port 8000] [--host 127.0.0.1] [--db var/spiel.db] [--proxy]");
  process.exit(0);
}
const portText = optionen.port ?? process.env.PORT ?? "8000";
const port = Number(portText);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`Ungültiger Port: ${portText}`);
  process.exit(2);
}
const host = optionen.host || process.env.HOST || "127.0.0.1";
const dbPfad = optionen.db || process.env.DB || `${wurzel}var/spiel.db`;
const proxy = optionen.proxy || !!process.env.PROXY;

let roh;
try {
  roh = readFileSync(`${web}/data/leipzig.json.gz`);
} catch {
  console.error("web/data/leipzig.json.gz fehlt – zuerst tools/build_data.py ausführen (siehe README).");
  process.exit(1);
}
const daten = aufbereiten(JSON.parse(gunzipSync(roh).toString("utf8")));
const speicher = new Speicher(dbPfad);
const zeit = () => new Date().toLocaleTimeString("de-DE", { timeZone: "Europe/Berlin" });
const server = spielServer({
  daten, speicher, web, vertraueProxy: proxy,
  protokoll: (text) => console.log(`${zeit()}  ${text}`),
});

server.on("error", (e) => {
  console.error(e.code === "EADDRINUSE" ? `Port ${port} ist schon belegt – anderen wählen, z. B. npm start -- --port ${port + 1}` : e);
  process.exit(1);
});
server.listen(port, host, () => {
  console.log(`Leipzig-Spiel läuft auf http://${host === "0.0.0.0" ? "localhost" : host}:${port} (Datenstand ${daten.meta.datenstand}, DB ${dbPfad})`);
});

let gewarnt = 0;
function beenden(signal) {
  // Strg+C, während jemand spielt: erst warnen, ein zweites Strg+C (innerhalb von 10 s) beendet wirklich
  const aktiv = server.aktive();
  if (signal === "SIGINT" && aktiv.length && Date.now() - gewarnt > 10_000) {
    gewarnt = Date.now();
    const liste = aktiv.map((a) => `${a.name} (Runde ${a.code})`).join(", ");
    console.log(`\n${zeit()}  Achtung, gerade spielen: ${liste}\n          Zum Beenden innerhalb von 10 s nochmal Strg+C drücken.`);
    return;
  }
  server.liveBeenden();
  server.close(() => {
    speicher.schliessen();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on("SIGINT", beenden);
process.on("SIGTERM", beenden);
