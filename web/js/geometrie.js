/*
 * Geometrie-Helfer für Trefferprüfung und Abstände.
 *
 * Alle Koordinaten sind Kartenmeter (x nach Osten, y nach Süden).
 * Ringe und Linienzüge liegen als flache Arrays vor: [x0, y0, x1, y1, …].
 */

/** Liegt (px, py) in der Fläche aus mehreren Ringen? (Even-odd-Regel, Löcher inklusive) */
export function punktInRingen(px, py, ringe) {
  let drin = false;
  for (const r of ringe) {
    const n = r.length;
    for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
      const xi = r[i], yi = r[i + 1], xj = r[j], yj = r[j + 1];
      if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) drin = !drin;
    }
  }
  return drin;
}

/** Nächster Punkt auf einem Segment a–b zu p. */
function naechsterAufSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const ll = dx * dx + dy * dy;
  let t = ll ? ((px - ax) * dx + (py - ay) * dy) / ll : 0;
  t = Math.max(0, Math.min(1, t));
  return [ax + t * dx, ay + t * dy];
}

/**
 * Nächster Punkt auf einer Menge von Linienzügen (oder Ringrändern).
 * Gibt { d, x, y } zurück (d = Abstand in Metern).
 */
export function naechsterPunkt(px, py, zuege, geschlossen = false) {
  let best = { d: Infinity, x: px, y: py };
  for (const z of zuege) {
    const n = z.length;
    if (n === 2) {
      const d = Math.hypot(z[0] - px, z[1] - py);
      if (d < best.d) best = { d, x: z[0], y: z[1] };
      continue;
    }
    const ende = geschlossen ? n : n - 2;
    for (let i = 0; i < ende; i += 2) {
      const j = (i + 2) % n;
      const [qx, qy] = naechsterAufSegment(px, py, z[i], z[i + 1], z[j], z[j + 1]);
      const d = Math.hypot(qx - px, qy - py);
      if (d < best.d) best = { d, x: qx, y: qy };
    }
  }
  return best;
}

/** Begrenzungsrahmen [minX, minY, maxX, maxY] einer Liste flacher Arrays. */
export function rahmen(listen) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const a of listen) {
    for (let i = 0; i < a.length; i += 2) {
      if (a[i] < x0) x0 = a[i];
      if (a[i] > x1) x1 = a[i];
      if (a[i + 1] < y0) y0 = a[i + 1];
      if (a[i + 1] > y1) y1 = a[i + 1];
    }
  }
  return [x0, y0, x1, y1];
}

/** Abstand eines Punktes zu einem Rahmen (0, wenn drin). */
export function abstandZuRahmen(px, py, r) {
  const dx = Math.max(r[0] - px, 0, px - r[2]);
  const dy = Math.max(r[1] - py, 0, py - r[3]);
  return Math.hypot(dx, dy);
}

/** Entfernung hübsch formatiert: "80 m", "1,2 km" */
export function formatEntfernung(m) {
  if (m < 1000) return `${Math.round(m / 10) * 10} m`;
  return `${(m / 1000).toLocaleString("de-DE", { maximumFractionDigits: m < 10000 ? 1 : 0 })} km`;
}
