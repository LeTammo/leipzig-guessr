/*
 * Leistungsprofil: Wie viel Karte wird im Voraus gezeichnet und wie viel Speicher darf sie belegen?
 *
 *   voll     – kräftiger PC: die ganze Stadt wird im Hintergrund in mehreren Maßstäben gezeichnet und behalten,
 *              Zoomen und Verschieben laufen danach ohne Nachladen
 *   mittel   – schwächerer PC oder Laptop: dasselbe nur in den groben Maßstäben
 *   sparsam  – Handy, Tablet, Datensparmodus: nur zeichnen, was gerade zu sehen ist
 *
 * vorrat: Speicher (MB) für die vorgezeichnete Karte · speicher: für Kacheln der aktuellen Ansicht
 * bewegt/ruhig: Zeichenzeit je Bild in ms und Höchstzahl neuer Kacheln, während und nach einer Bewegung
 */
const PROFILE = {
  voll: { vorrat: 480, speicher: 256, ring: 2, bewegt: { ms: 7, max: 8 }, ruhig: { ms: 12, max: 30 } },
  mittel: { vorrat: 130, speicher: 128, ring: 1, bewegt: { ms: 5, max: 3 }, ruhig: { ms: 12, max: 10 } },
  sparsam: { vorrat: 0, speicher: 48, ring: 1, bewegt: { ms: 5, max: 1 }, ruhig: { ms: 12, max: 3 } },
};

function erkennen() {
  const fingerbedienung = matchMedia("(pointer: coarse)").matches;
  const kerne = navigator.hardwareConcurrency || 4;
  const ram = navigator.deviceMemory; // GB; nur Chrome und Edge verraten es
  if (fingerbedienung || navigator.connection?.saveData || ram < 4) return "sparsam";
  return kerne >= 6 && (ram === undefined || ram >= 8) ? "voll" : "mittel";
}

/** Profil zur Einstellung „auto“, „voll“ oder „sparsam“: → { name, vorrat, speicher, … } */
export function leistungsprofil(wahl = "auto") {
  const name = Object.hasOwn(PROFILE, wahl) ? wahl : erkennen();
  return { name, ...PROFILE[name] };
}
