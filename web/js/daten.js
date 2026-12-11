/*
 * Lädt die Spieldaten (web/data/leipzig.json.gz, erzeugt von tools/build_data.py).
 */
import { rahmen } from "./geometrie.js";

const DATEN_URL = "data/leipzig.json.gz";

async function ladeMitFortschritt(url, fortschritt) {
  const antwort = await fetch(url);
  if (!antwort.ok) throw new Error(`${url}: HTTP ${antwort.status}`);
  const gesamt = Number(antwort.headers.get("Content-Length")) || 0;
  if (!antwort.body || !gesamt) return new Uint8Array(await antwort.arrayBuffer());
  const leser = antwort.body.getReader();
  const teile = [];
  let geladen = 0;
  for (;;) {
    const { done, value } = await leser.read();
    if (done) break;
    teile.push(value);
    geladen += value.length;
    fortschritt?.(Math.min(1, geladen / gesamt));
  }
  return new Uint8Array(await new Blob(teile).arrayBuffer());
}

/** Entpackt gzip – außer der Server hat schon entpackt (Content-Encoding: gzip). */
async function alsText(bytes) {
  const gzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (!gzip) return new TextDecoder().decode(bytes);
  const strom = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(strom).text();
}

export async function ladeDaten(fortschritt) {
  return aufbereiten(JSON.parse(await alsText(await ladeMitFortschritt(DATEN_URL, fortschritt))));
}

/** Ergänzt die geladenen Rohdaten um abgeleitete Felder (auch der Server nutzt das). */
export function aufbereiten(daten) {
  // Haltestellen: Punktgruppen in einzelne Punkte [x, y] zerlegen. S-Bahnhöfe (nur S-Bahn-Linien)
  // verlieren das vorangestellte "Leipzig " ("Leipzig Markt" → "Markt").
  for (const h of daten.haltestellen) {
    h.sbahn = h.linien.length > 0 && h.linien.every((l) => /^S\d/.test(l));
    if (h.sbahn) {
      const kurz = h.name.replace(/^Leipzig /, "").replace(/^Hbf\b/, "Hauptbahnhof").replace(/\s*\(S-Bahn\)$/, "");
      // "Leipzig Nord" bleibt so, sonst stünde nur "Nord" da
      h.anzeigename = /^(Nord|Süd|Ost|West)$/.test(kurz) ? h.name : kurz;
    } else {
      h.anzeigename = h.name;
    }
    h.punkte = [];
    for (const g of h.geom) for (let i = 0; i < g.length; i += 2) h.punkte.push([g[i], g[i + 1]]);
  }

  // Begrenzungsrahmen vorberechnen (beschleunigt die Suche nach der nächsten Straße usw.)
  for (const liste of [daten.ortsteile, daten.strassen, daten.linien, daten.haltestellen, daten.orte, daten.hintergrund]) {
    for (const el of liste) el.rahmen = rahmen(el.geom);
  }
  return daten;
}
