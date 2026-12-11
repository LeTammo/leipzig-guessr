#!/usr/bin/env python3
"""
Baut aus den Rohdaten (data/raw/, von tools/fetch_data.py) und content/*.json die
Spieldaten web/data/leipzig.json.gz und das Protokoll data/bericht.txt.

    python3 tools/build_data.py

Koordinaten
-----------
Alle Geometrien werden nach UTM Zone 33N (Meter) umgerechnet und relativ zu
einem Ursprung in der Leipziger Innenstadt gespeichert: x nach Osten, y nach
SÜDEN (wie Bildschirmkoordinaten), ganzzahlig in Metern. Damit kann das Spiel
Abstände direkt in Metern rechnen. Flächen und Linien werden als Listen von
"Ringen" bzw. "Linienzügen" gespeichert, jeder als flache Liste [x0, y0, x1, y1, …].
"""

import gzip
import json
import math
import re
import time
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
CONTENT = ROOT / "content"
DATEN_PFAD = ROOT / "web" / "data" / "leipzig.json.gz"
BERICHT_PFAD = ROOT / "data" / "bericht.txt"

# Kartenausschnitt wie in fetch_data.py (Süd, West, Nord, Ost)
BBOX = (51.19, 12.15, 51.48, 12.62)
# Ursprung der Kartenkoordinaten (ungefähr Markt / Altes Rathaus)
URSPRUNG = (51.3405, 12.3747)

bericht_zeilen = []


def log(*teile):
    text = " ".join(str(t) for t in teile)
    print(text)
    bericht_zeilen.append(text)


# ==========================================================================
# Koordinaten: WGS84 → UTM 33N → Kartenkoordinaten
# ==========================================================================

_A = 6378137.0
_F = 1 / 298.257223563
_E2 = _F * (2 - _F)
_EP2 = _E2 / (1 - _E2)
_K0 = 0.9996
_LON0 = math.radians(15.0)  # Mittelmeridian der Zone 33


def utm33(lat, lon):
    """Geographische Koordinaten (Grad) → UTM 33N (Rechtswert, Hochwert in Metern)."""
    phi = math.radians(lat)
    lam = math.radians(lon)
    s, c = math.sin(phi), math.cos(phi)
    n = _A / math.sqrt(1 - _E2 * s * s)
    t = math.tan(phi) ** 2
    cc = _EP2 * c * c
    a = c * (lam - _LON0)
    e4, e6 = _E2 * _E2, _E2 ** 3
    m = _A * ((1 - _E2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * phi
              - (3 * _E2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * math.sin(2 * phi)
              + (15 * e4 / 256 + 45 * e6 / 1024) * math.sin(4 * phi)
              - (35 * e6 / 3072) * math.sin(6 * phi))
    x = _K0 * n * (a + (1 - t + cc) * a ** 3 / 6
                   + (5 - 18 * t + t * t + 72 * cc - 58 * _EP2) * a ** 5 / 120) + 500000
    y = _K0 * (m + n * math.tan(phi) * (a * a / 2 + (5 - t + 9 * cc + 4 * cc * cc) * a ** 4 / 24
                                        + (61 - 58 * t + t * t + 600 * cc - 330 * _EP2) * a ** 6 / 720))
    return x, y


_E0, _N0 = utm33(*URSPRUNG)


def von_utm(e, n):
    """UTM 33N → Kartenkoordinaten (Meter, y nach Süden)."""
    return (e - _E0, _N0 - n)


def proj(lat, lon):
    """Geographische Koordinaten → Kartenkoordinaten."""
    return von_utm(*utm33(lat, lon))


# ==========================================================================
# Geometrie-Helfer (Punkte sind Tupel (x, y) in Kartenmetern)
# ==========================================================================

def vereinfachen(punkte, toleranz):
    """Douglas-Peucker-Vereinfachung eines Linienzugs (iterativ)."""
    if len(punkte) <= 2:
        return list(punkte)
    behalten = [False] * len(punkte)
    behalten[0] = behalten[-1] = True
    stapel = [(0, len(punkte) - 1)]
    tol2 = toleranz * toleranz
    while stapel:
        i, j = stapel.pop()
        ax, ay = punkte[i]
        bx, by = punkte[j]
        dx, dy = bx - ax, by - ay
        ll = dx * dx + dy * dy
        max_d, idx = -1.0, -1
        for k in range(i + 1, j):
            px, py = punkte[k]
            if ll == 0:
                d = (px - ax) ** 2 + (py - ay) ** 2
            else:
                tt = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / ll))
                d = (ax + tt * dx - px) ** 2 + (ay + tt * dy - py) ** 2
            if d > max_d:
                max_d, idx = d, k
        if max_d > tol2:
            behalten[idx] = True
            stapel.append((i, idx))
            stapel.append((idx, j))
    return [p for p, b in zip(punkte, behalten) if b]


def flach(punkte):
    """[(x, y), …] → [x0, y0, x1, y1, …] mit ganzen Metern, doppelte Punkte entfernt."""
    aus = []
    lx = ly = None
    for x, y in punkte:
        xi, yi = int(round(x)), int(round(y))
        if xi == lx and yi == ly:
            continue
        aus += [xi, yi]
        lx, ly = xi, yi
    return aus


def flaeche(ring):
    """Vorzeichenbehaftete Fläche eines Rings (Shoelace)."""
    s = 0.0
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        s += x1 * y2 - x2 * y1
    return s / 2


def laenge(punkte):
    return sum(math.dist(punkte[i], punkte[i + 1]) for i in range(len(punkte) - 1))


def punkt_in_ringen(px, py, ringe):
    """Even-odd-Test: liegt der Punkt in der durch die Ringe beschriebenen Fläche?"""
    drin = False
    for ring in ringe:
        n = len(ring)
        j = n - 1
        for i in range(n):
            xi, yi = ring[i]
            xj, yj = ring[j]
            if (yi > py) != (yj > py) and px < (xj - xi) * (py - yi) / (yj - yi) + xi:
                drin = not drin
            j = i
    return drin


def schwerpunkt(ring):
    a = flaeche(ring)
    if abs(a) < 1e-9:
        xs = [p[0] for p in ring]
        ys = [p[1] for p in ring]
        return (sum(xs) / len(xs), sum(ys) / len(ys))
    cx = cy = 0.0
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        f = x1 * y2 - x2 * y1
        cx += (x1 + x2) * f
        cy += (y1 + y2) * f
    return (cx / (6 * a), cy / (6 * a))


def innerer_punkt(ringe):
    """Ein Punkt, der sicher in der Fläche liegt (für Markierungen/Zoom).

    Nimmt den Schwerpunkt des größten Rings; liegt der außerhalb (z. B. bei
    U-förmigen Flächen), wird eine horizontale Abtastlinie verwendet."""
    groesster = max(ringe, key=lambda r: abs(flaeche(r)))
    cx, cy = schwerpunkt(groesster)
    if punkt_in_ringen(cx, cy, ringe):
        return (cx, cy)
    ys = [p[1] for p in groesster]
    for anteil in (0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8):
        y = min(ys) + anteil * (max(ys) - min(ys))
        schnitte = []
        for ring in ringe:
            n = len(ring)
            for i in range(n):
                (x1, y1), (x2, y2) = ring[i], ring[(i + 1) % n]
                if (y1 > y) != (y2 > y):
                    schnitte.append(x1 + (y - y1) * (x2 - x1) / (y2 - y1))
        schnitte.sort()
        best = None
        for i in range(0, len(schnitte) - 1, 2):
            w = schnitte[i + 1] - schnitte[i]
            if best is None or w > best[0]:
                best = (w, (schnitte[i] + schnitte[i + 1]) / 2)
        if best:
            return (best[1], y)
    return (cx, cy)


def zusammenfuegen(zuege, schliessen=False):
    """Fügt Linienzüge mit gemeinsamen Endpunkten zusammen.

    schliessen=True: Ringe bilden (für Multipolygone aus mehreren Wegen).
    Gibt eine Liste von Linienzügen zurück; bei schliessen=True nur Ringe,
    deren Anfang und Ende übereinstimmen (unvollständige werden notfalls
    geschlossen, wenn die Lücke klein ist)."""
    def key(p):
        return (round(p[0], 1), round(p[1], 1))

    zuege = [list(z) for z in zuege if len(z) >= 2]
    fertig = []
    offen = []
    for z in zuege:
        if schliessen and key(z[0]) == key(z[-1]) and len(z) >= 4:
            fertig.append(z)
        else:
            offen.append(z)
    ende_index = defaultdict(set)
    for i, z in enumerate(offen):
        ende_index[key(z[0])].add(i)
        ende_index[key(z[-1])].add(i)
    benutzt = [False] * len(offen)

    def nimm(i):
        benutzt[i] = True
        ende_index[key(offen[i][0])].discard(i)
        ende_index[key(offen[i][-1])].discard(i)

    for i in range(len(offen)):
        if benutzt[i]:
            continue
        nimm(i)
        kette = list(offen[i])
        # nach hinten verlängern, dann nach vorne
        for richtung in (0, 1):
            while True:
                if schliessen and key(kette[0]) == key(kette[-1]):
                    break
                ende = kette[-1] if richtung == 0 else kette[0]
                kandidaten = [j for j in ende_index.get(key(ende), ()) if not benutzt[j]]
                if not kandidaten:
                    break
                j = kandidaten[0]
                nimm(j)
                z = offen[j]
                if richtung == 0:
                    if key(z[0]) != key(ende):
                        z = z[::-1]
                    kette.extend(z[1:])
                else:
                    if key(z[-1]) != key(ende):
                        z = z[::-1]
                    kette = z[:-1] + kette
        if schliessen:
            if key(kette[0]) != key(kette[-1]):
                if len(kette) >= 3 and math.dist(kette[0], kette[-1]) < 50:
                    kette.append(kette[0])
                else:
                    continue  # unvollständiger Ring (z. B. am Kartenrand abgeschnitten)
            fertig.append(kette)
        else:
            fertig.append(kette)
    return fertig


def geom_punkte(geometrie):
    """Overpass-Geometrie [{lat, lon}, …] → Liste von Linienzügen in Kartenkoordinaten.

    Fehlende Punkte (null, z. B. außerhalb des Abfragebereichs) trennen den Zug."""
    zuege, aktuell = [], []
    for g in geometrie or []:
        if g is None:
            if len(aktuell) >= 2:
                zuege.append(aktuell)
            aktuell = []
        else:
            aktuell.append(proj(g["lat"], g["lon"]))
    if len(aktuell) >= 2:
        zuege.append(aktuell)
    return zuege


def ringe_aus_element(el):
    """Flächenringe eines Overpass-Wegs oder Multipolygons (Kartenkoordinaten)."""
    if el["type"] == "way":
        zuege = geom_punkte(el.get("geometry"))
        if len(zuege) == 1 and len(zuege[0]) >= 4 and math.dist(zuege[0][0], zuege[0][-1]) < 1:
            return zuege
        return []
    if el["type"] == "relation":
        teile = []
        for m in el.get("members", []):
            if m.get("type") == "way" and m.get("role") in ("outer", "inner", ""):
                teile += geom_punkte(m.get("geometry"))
        return zusammenfuegen(teile, schliessen=True)
    return []


def linien_aus_element(el):
    if el["type"] == "way":
        return geom_punkte(el.get("geometry"))
    if el["type"] == "relation":
        teile = []
        for m in el.get("members", []):
            if m.get("type") == "way":
                teile += geom_punkte(m.get("geometry"))
        return zusammenfuegen(teile)
    return []


def lade_json(name):
    pfad = RAW / name
    if not pfad.exists():
        return None
    return json.loads(pfad.read_text(encoding="utf-8"))


def kartenrahmen():
    s, w, n, o = BBOX
    ecken = [proj(s, w), proj(s, o), proj(n, w), proj(n, o)]
    xs = [p[0] for p in ecken]
    ys = [p[1] for p in ecken]
    return (min(xs), min(ys), max(xs), max(ys))


def clip_auf_rahmen(zug, rahmen):
    """Schneidet einen Linienzug grob auf den Kartenrahmen zu (Punkte außerhalb fallen weg)."""
    x0, y0, x1, y1 = rahmen
    teile, aktuell = [], []
    for p in zug:
        if x0 <= p[0] <= x1 and y0 <= p[1] <= y1:
            aktuell.append(p)
        else:
            if len(aktuell) >= 2:
                teile.append(aktuell)
            aktuell = []
    if len(aktuell) >= 2:
        teile.append(aktuell)
    return teile


class Raster:
    """Einfaches Gitter für Nachbarschaftssuchen (Punkte → Objekt-IDs)."""

    def __init__(self, zelle):
        self.zelle = zelle
        self.zellen = defaultdict(set)

    def _k(self, x, y):
        return (int(x // self.zelle), int(y // self.zelle))

    def add(self, x, y, wert):
        self.zellen[self._k(x, y)].add(wert)

    def nahe(self, x, y):
        kx, ky = self._k(x, y)
        aus = set()
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                aus |= self.zellen.get((kx + dx, ky + dy), set())
        return aus


class UnionFind:
    def __init__(self, n):
        self.p = list(range(n))

    def find(self, i):
        while self.p[i] != i:
            self.p[i] = self.p[self.p[i]]
            i = self.p[i]
        return i

    def union(self, a, b):
        self.p[self.find(a)] = self.find(b)


def gruppieren(punktlisten, abstand):
    """Gruppiert Objekte (je eine Liste von Punkten), die näher als `abstand` beieinander liegen."""
    raster = Raster(abstand)
    uf = UnionFind(len(punktlisten))
    for i, pts in enumerate(punktlisten):
        for x, y in pts:
            for j in raster.nahe(x, y):
                if j != i and uf.find(j) != uf.find(i):
                    # genauer prüfen
                    if any(math.dist((x, y), q) <= abstand for q in punktlisten[j]):
                        uf.union(i, j)
        for x, y in pts:
            raster.add(x, y, i)
    gruppen = defaultdict(list)
    for i in range(len(punktlisten)):
        gruppen[uf.find(i)].append(i)
    return list(gruppen.values())


def dichte_punkte(zug, abstand=40):
    """Punkte entlang eines Linienzugs im Abstand von höchstens `abstand` Metern (für Gruppierung)."""
    aus = [zug[0]]
    for a, b in zip(zug, zug[1:]):
        d = math.dist(a, b)
        n = int(d // abstand)
        for k in range(1, n + 1):
            t = k / (n + 1)
            aus.append((a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])))
        aus.append(b)
    return aus


# ==========================================================================
# 1. Stadtgrenze und Ortsteile
# ==========================================================================

def stadtgrenze_aus_ortsteilen(ortsteile):
    """Stadtgrenze = Außenkanten aller Ortsteile.

    Eine Kante eines Ortsteils liegt innen, wenn ihre Mitte (fast) auf dem Rand
    eines anderen Ortsteils liegt. Die übrigen Kanten bilden die Stadtgrenze.
    Gibt (Stadtgrenze, innere Grenzen) als Listen von Linienzügen zurück. Jede innere
    Grenze kommt nur einmal vor (vom Ortsteil mit der kleineren Nummer), damit die Karte
    gemeinsame Grenzen nicht doppelt und mit versetzten Strichen zeichnet."""
    raster = Raster(200)
    kanten = []  # (ortsteil-index, a, b)
    for i, ot in enumerate(ortsteile):
        for ring in ot["ringe"]:
            for a, b in zip(ring, ring[1:]):
                if a != b:
                    k = len(kanten)
                    kanten.append((i, a, b))
                    for t in (0, 0.5, 1):
                        raster.add(a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), k)

    def abstand_segment(p, a, b):
        dx, dy = b[0] - a[0], b[1] - a[1]
        ll = dx * dx + dy * dy
        t = 0 if ll == 0 else max(0, min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / ll))
        return math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1])

    aussen, innen = [], []
    for i, a, b in kanten:
        m = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
        nachbarn = {kanten[k][0] for k in raster.nahe(*m)
                    if kanten[k][0] != i and abstand_segment(m, kanten[k][1], kanten[k][2]) < 3}
        if not nachbarn:
            aussen.append([a, b])
        elif min(nachbarn) > i:
            innen.append([a, b])
    return zusammenfuegen(aussen), zusammenfuegen(innen)


def baue_grenzen(einst):
    """Ortsteile (Stadt Leipzig, sonst OSM) und daraus die Stadtgrenze."""
    ortsteile = []
    quelle = None
    stadt = lade_json("ortsteile_stadt.json")
    if stadt:
        for f in stadt["features"]:
            p = f["properties"]
            name = p.get("Name") or p.get("name") or p.get("OT_Name")
            geo = f["geometry"]
            polys = geo["coordinates"] if geo["type"] == "MultiPolygon" else [geo["coordinates"]]
            ringe = []
            for poly in polys:
                for ring in poly:
                    ringe.append([von_utm(e, n) for e, n, *_ in ring])
            ortsteile.append({"name": name, "nr": str(p.get("OT", "")), "ringe": ringe})
        quelle = "Stadt Leipzig"
    else:
        # Ersatz: Ortsteile aus OpenStreetMap (python3 tools/fetch_data.py grenzen)
        grenzen = lade_json("grenzen.json")
        for el in (grenzen or {}).get("elements", []):
            tags = el.get("tags", {})
            if el["type"] == "relation" and tags.get("admin_level") == "10":
                ringe = ringe_aus_element(el)
                if ringe:
                    ortsteile.append({"name": tags.get("name"), "nr": "", "ringe": ringe})
        quelle = "OpenStreetMap"
    if not ortsteile:
        raise SystemExit("!! Keine Ortsteile gefunden – bitte zuerst python3 tools/fetch_data.py ausführen.")
    log(f"Ortsteile: {len(ortsteile)} (Quelle: {quelle})")

    leicht = set(einst["ortsteile"]["leicht"])
    schwer = set(einst["ortsteile"]["schwer"])
    for ot in ortsteile:
        ot["schwierigkeit"] = 1 if ot["name"] in leicht else 3 if ot["name"] in schwer else 2
        ot["flaeche"] = sum(flaeche(r) for r in ot["ringe"])
        ot["mitte"] = innerer_punkt(ot["ringe"])
    for n in (leicht | schwer) - {o["name"] for o in ortsteile}:
        log(f"   Hinweis: Ortsteil '{n}' aus einstellungen.json gibt es nicht.")

    grenze, innen = stadtgrenze_aus_ortsteilen(ortsteile)
    log(f"Stadtgrenze: {len(grenze)} Linienzug/-züge, {sum(laenge(z) for z in grenze) / 1000:.0f} km")
    log(f"Ortsteilgrenzen: {len(innen)} Linienzug/-züge, {sum(laenge(z) for z in innen) / 1000:.0f} km")
    return ortsteile, grenze, innen, quelle


class Stadt:
    """Prüft, ob ein Punkt in Leipzig liegt (= in einem der Ortsteile)."""

    def __init__(self, ortsteile):
        self.teile = []
        for ot in ortsteile:
            pts = [p for r in ot["ringe"] for p in r]
            r = (min(p[0] for p in pts), min(p[1] for p in pts), max(p[0] for p in pts), max(p[1] for p in pts))
            self.teile.append((r, ot["ringe"]))
        self.rahmen = (min(t[0][0] for t in self.teile), min(t[0][1] for t in self.teile),
                       max(t[0][2] for t in self.teile), max(t[0][3] for t in self.teile))

    def enthaelt(self, x, y):
        for (x0, y0, x1, y1), ringe in self.teile:
            if x0 <= x <= x1 and y0 <= y <= y1 and punkt_in_ringen(x, y, ringe):
                return True
        return False


# ==========================================================================
# 2. Natur: Wasser, Parks, Wald, Kleingärten, Friedhöfe, Bahn
# ==========================================================================

def baue_natur(einst):
    daten = lade_json("natur.json")
    flaechen = []  # (art, name, ringe)
    linien = []    # (art, name, züge)
    if not daten:
        log("!! data/raw/natur.json fehlt")
        return flaechen, linien
    mins = einst["natur"]
    gesehen = set()
    for el in daten["elements"]:
        key = (el["type"], el["id"])
        if key in gesehen:
            continue
        gesehen.add(key)
        t = el.get("tags", {})
        name = t.get("name", "")
        art = None
        if t.get("natural") == "water":
            # Flüsse/Kanäle als Fläche getrennt von Seen und Teichen (eigene Kartenebenen)
            fluss = t.get("water") in ("river", "canal", "stream", "oxbow", "rapids", "lock", "fish_pass")
            art, minimum = ("flussflaeche" if fluss else "wasser"), mins["min_wasser_m2"]
        elif t.get("leisure") == "park":
            art, minimum = "park", mins["min_park_m2"]
        elif t.get("landuse") == "forest" or t.get("natural") == "wood":
            art, minimum = "wald", mins["min_wald_m2"]
        elif t.get("landuse") == "allotments":
            art, minimum = "kleingarten", mins["min_kleingarten_m2"]
        elif t.get("landuse") == "cemetery" or t.get("amenity") == "grave_yard":
            art, minimum = "friedhof", mins["min_friedhof_m2"]
        if art:
            ringe = ringe_aus_element(el)
            if not ringe:
                continue
            gesamt = abs(sum(abs(flaeche(r)) for r in ringe))
            if gesamt < minimum:
                continue
            flaechen.append((art, name, ringe))
            continue
        if t.get("waterway") in ("river", "canal", "stream") and el["type"] == "way":
            linien.append(("fluss" if t["waterway"] != "stream" else "bach", name, linien_aus_element(el)))
        elif t.get("railway") == "rail" and el["type"] == "way":
            linien.append(("bahn", "", linien_aus_element(el)))
        elif t.get("aeroway") == "runway" and el["type"] == "way":
            linien.append(("piste", "", linien_aus_element(el)))
    zaehler = defaultdict(int)
    for art, *_ in flaechen + linien:
        zaehler[art] += 1
    log("Natur/Hintergrund:", dict(zaehler))
    return flaechen, linien


# ==========================================================================
# 3. Straßen
# ==========================================================================

KLASSE = {  # je kleiner, desto wichtiger
    "motorway": 0, "trunk": 1, "primary": 2, "secondary": 3, "tertiary": 4,
    "unclassified": 5, "residential": 5, "living_street": 6, "road": 6,
    "pedestrian": 6, "service": 7,
}


def baue_strassen(einst, stadt):
    daten = lade_json("strassen.json")
    if not daten:
        log("!! data/raw/strassen.json fehlt")
        return [], []
    cfg = einst["strassen"]
    nach_name = defaultdict(list)  # name → [(klasse, zug, ist_flaeche)]
    autobahnen = []
    for el in daten["elements"]:
        if el["type"] != "way":
            continue
        t = el.get("tags", {})
        hw = t.get("highway")
        if hw not in KLASSE:
            continue
        zuege = geom_punkte(el.get("geometry"))
        if hw in ("motorway", "trunk") and not t.get("name"):
            autobahnen += zuege
            continue
        name = t.get("name")
        if not name:
            continue
        ist_flaeche = t.get("area") == "yes"
        for z in zuege:
            nach_name[name].append((KLASSE[hw], z, ist_flaeche))

    strassen = []
    for name, teile in nach_name.items():
        # Gleichnamige Straßen in verschiedenen Stadtteilen getrennt halten
        gruppen = gruppieren([dichte_punkte(z, 40) for _, z, _ in teile], cfg["gruppenabstand_m"])
        abschnitte = []
        for g in gruppen:
            zuege = zusammenfuegen([teile[i][1] for i in g])
            klasse = min(teile[i][0] for i in g)
            nur_flaeche = all(teile[i][2] for i in g)
            l = sum(laenge(z) for z in zuege)
            abschnitte.append({"zuege": zuege, "klasse": klasse, "laenge": l, "nur_flaeche": nur_flaeche})
        klasse = min(a["klasse"] for a in abschnitte)
        l_max = max(a["laenge"] for a in abschnitte)
        # Wichtigste Klasse und Länge bestimmen die Schwierigkeit
        if klasse <= 3 or l_max >= cfg["laenge_leicht_m"]:
            schw = 1
        elif klasse == 4 or l_max >= cfg["laenge_mittel_m"]:
            schw = 2
        else:
            schw = 3
        if len(abschnitte) > 1:
            schw = min(3, schw + 1)
        # Als Frage nur echte Straßen: keine reinen Platzflächen, keine reinen
        # Zufahrten (service), keine Mini-Stummel, und nur innerhalb der Stadt.
        frage = (klasse <= 6 and l_max >= 60 and not all(a["nur_flaeche"] for a in abschnitte))
        if frage:
            frage = any(stadt.enthaelt(*a["zuege"][0][len(a["zuege"][0]) // 2]) for a in abschnitte)
        if klasse == 7 and not frage:
            continue  # unbenannte Bedeutung, nicht zeichnen
        strassen.append({
            "name": name, "klasse": klasse, "schwierigkeit": schw, "frage": frage,
            "laenge": round(sum(a["laenge"] for a in abschnitte)),
            "teile": len(abschnitte),
            "zuege": [z for a in abschnitte for z in a["zuege"]],
        })
    log(f"Straßen: {len(strassen)} Namen, davon {sum(s['frage'] for s in strassen)} als Frage "
        f"(leicht/mittel/schwer: {[sum(1 for s in strassen if s['frage'] and s['schwierigkeit'] == k) for k in (1, 2, 3)]}); "
        f"{sum(1 for s in strassen if s['teile'] > 1)} Namen kommen mehrfach vor")
    return strassen, autobahnen


# ==========================================================================
# 4. Linien und Haltestellen
# ==========================================================================

def haltestellen_name(name):
    name = name.strip()
    name = re.sub(r"^Leipzig,\s*", "", name)
    return name


def baue_verkehr(einst, rahmen, stadt):
    daten = lade_json("verkehr.json")
    if not daten:
        log("!! data/raw/verkehr.json fehlt")
        return [], []
    cfg = einst["linien"]
    knoten = {}     # id → (tags, x, y)
    bahnsteige = {}  # way-id → (tags, x, y)
    routen = []
    for el in daten["elements"]:
        if el["type"] == "node" and "tags" in el:
            knoten[el["id"]] = (el["tags"], *proj(el["lat"], el["lon"]))
        elif el["type"] == "way" and "center" in el:
            c = el["center"]
            bahnsteige[el["id"]] = (el.get("tags", {}), *proj(c["lat"], c["lon"]))
        elif el["type"] == "relation" and el.get("tags", {}).get("type") == "route":
            routen.append(el)

    def art_von(t):
        r = t.get("route")
        ref = (t.get("ref") or "").strip()
        if r == "tram" and re.match(cfg["strassenbahn_ref"], ref):
            return "tram", ref
        if r == "bus" and re.match(cfg["bus_ref"], ref):
            return "bus", ref
        if r in ("train", "light_rail") and re.match(cfg["sbahn_ref"], ref):
            return "sbahn", ref.replace(" ", "")
        return None, ref

    # Haltestellenbereiche (stop_area) liefern die "offiziellen" Namen; einzelne
    # Bahnsteige heißen in OSM manchmal nur "Steig A" o. ä.
    bereich_name = {}
    for el in daten["elements"]:
        t = el.get("tags", {})
        if el["type"] == "relation" and t.get("public_transport") == "stop_area" and t.get("name"):
            for m in el.get("members", []):
                bereich_name.setdefault((m["type"], m["ref"]), t["name"])

    linien = {}
    for rel in routen:
        t = rel["tags"]
        art, ref = art_von(t)
        if not art:
            continue
        # Busse: nur Linien der LVB (bzw. ohne Angabe), keine Regionalbusse
        if art == "sbahn" and "mitteldeutsch" not in t.get("network", "").lower():
            continue  # nur S-Bahn Mitteldeutschland
        if art == "bus":
            betreiber = (t.get("operator", "") + " " + t.get("network", "")).lower()
            if betreiber.strip() and "lvb" not in betreiber and "leipziger verkehrsbetriebe" not in betreiber \
                    and "mdv" not in betreiber:
                continue
        key = (art, ref)
        lin = linien.setdefault(key, {"art": art, "ref": ref, "wege": {}, "halte": [], "namen": set()})
        lin["namen"].add(t.get("name", ""))
        for m in rel.get("members", []):
            rolle = m.get("role", "")
            if m["type"] == "way" and not rolle.startswith("platform") and m.get("geometry"):
                if m["ref"] not in lin["wege"]:
                    lin["wege"][m["ref"]] = geom_punkte(m["geometry"])
            elif rolle.startswith("stop") or rolle.startswith("platform"):
                if m["type"] == "node" and m["ref"] in knoten:
                    tags, x, y = knoten[m["ref"]]
                elif m["type"] == "way" and m["ref"] in bahnsteige:
                    tags, x, y = bahnsteige[m["ref"]]
                else:
                    continue
                name = bereich_name.get((m["type"], m["ref"])) or tags.get("name")
                if name:
                    lin["halte"].append((haltestellen_name(name), x, y))

    sbahn_leicht = cfg.get("sbahn_schwierigkeit", 2)
    linien_aus = []
    for (art, ref), lin in sorted(linien.items(), key=lambda kv: (kv[0][0], int(re.sub(r"\D", "", kv[0][1]) or 0))):
        zuege = zusammenfuegen([z for zs in lin["wege"].values() for z in zs])
        zuege = [t for z in zuege for t in clip_auf_rahmen(z, rahmen)]
        if not zuege:
            continue
        if art == "tram":
            schw = 1 if ref in cfg["strassenbahn_leicht"] else 2
        elif art == "bus":
            schw = 2 if ref in cfg["bus_mittel"] else 3
        else:
            schw = sbahn_leicht
        # Endstellen aus dem Relationsnamen ("Tram 11: Schkeuditz => Markkleeberg-Ost")
        linien_aus.append({
            "art": art, "ref": ref, "schwierigkeit": schw, "zuege": zuege,
            "laenge": round(sum(laenge(z) for z in zuege)),
            "halte": lin["halte"],
        })
    log("Linien:", {a: [l["ref"] for l in linien_aus if l["art"] == a] for a in ("tram", "bus", "sbahn")})

    # ---- Haltestellen: gleichnamige Punkte bündeln -----------------------
    hcfg = einst["haltestellen"]
    nach_name = defaultdict(list)  # name → [(x, y, linien-schlüssel)]
    for lin in linien_aus:
        bez = {"tram": "Tram", "bus": "Bus", "sbahn": ""}[lin["art"]]
        lkey = f"{bez} {lin['ref']}".strip()
        for name, x, y in lin["halte"]:
            nach_name[name].append((x, y, lkey, lin["art"]))
    x0, y0, x1, y1 = rahmen
    haltestellen = []
    for name, pts in nach_name.items():
        gruppen = gruppieren([[(p[0], p[1])] for p in pts], hcfg["gruppenabstand_m"])
        orte = []
        alle_linien = set()
        arten = set()
        for g in gruppen:
            punkte = []
            for i in g:
                x, y = pts[i][0], pts[i][1]
                if not (x0 <= x <= x1 and y0 <= y <= y1):
                    continue
                if all(math.dist((x, y), q) > 15 for q in punkte):
                    punkte.append((x, y))
                alle_linien.add(pts[i][2])
                arten.add(pts[i][3])
            if punkte:
                orte.append(punkte)
        if not orte:
            continue
        n_linien = len(alle_linien)
        if n_linien >= hcfg["leicht_ab_linien"] or ("sbahn" in arten and n_linien >= 3):
            schw = 1
        elif "tram" in arten or "sbahn" in arten:
            schw = 2
        else:
            schw = 3
        if len(orte) > 1:
            schw = min(3, schw + 1)

        def sortkey(l):
            nr = re.sub(r"\D", "", l)
            return ({"T": 0, "B": 1, "S": 2}.get(l[0], 3), int(nr) if nr else 0)
        # Gefragt werden nur Haltestellen innerhalb der Stadtgrenze
        frage = any(stadt.enthaelt(x, y) for g in orte for x, y in g)
        haltestellen.append({
            "name": name, "schwierigkeit": schw, "orte": orte, "frage": frage,
            "linien": sorted(alle_linien, key=sortkey),
        })
    for lin in linien_aus:
        bez = {"tram": "Tram", "bus": "Bus", "sbahn": ""}[lin["art"]]
        lin["halte_namen"] = sorted({h[0] for h in lin["halte"]})
    log(f"Haltestellen: {len(haltestellen)}, davon {sum(h['frage'] for h in haltestellen)} als Frage (leicht/mittel/schwer: "
        f"{[sum(1 for h in haltestellen if h['frage'] and h['schwierigkeit'] == k) for k in (1, 2, 3)]})")
    return linien_aus, haltestellen


# ==========================================================================
# 5. Orte (aus content/orte.json)
# ==========================================================================

# Objekte, die nie als "Ort" gemeint sind, auch wenn sie gleich heißen
# (z. B. der Bahnsteig "Johannisplatz" oder ein Parkplatz "Kunstkraftwerk").
AUSSCHLUSS = {
    "public_transport": None, "railway": {"platform", "stop", "tram_stop", "halt", "subway_entrance"},
    "highway": {"bus_stop", "platform", "stop", "traffic_signals", "crossing"},
    "amenity": {"parking", "parking_entrance", "bicycle_parking", "charging_station", "taxi",
                "vending_machine", "atm", "post_box", "bench", "waste_basket", "parking_space"},
    "entrance": None, "advertising": None,
}


def ausgeschlossen(tags, gruppe):
    for k, werte in AUSSCHLUSS.items():
        if k in tags and k not in gruppe and (werte is None or tags[k] in werte):
            return True
    return False


def passt(tags, gruppe):
    if ausgeschlossen(tags, gruppe):
        return False
    for k, v in gruppe.items():
        if v == "*":
            if k not in tags:
                return False
        elif tags.get(k) != v:
            return False
    return True


def element_geometrie(el):
    """→ ("punkt", [(x, y)]) | ("flaeche", ringe) | ("linie", züge)"""
    if el["type"] == "node":
        return "punkt", [proj(el["lat"], el["lon"])]
    ringe = ringe_aus_element(el)
    if ringe and sum(abs(flaeche(r)) for r in ringe) > 50:
        return "flaeche", ringe
    zuege = linien_aus_element(el)
    if zuege:
        return "linie", zuege
    if "center" in el:
        return "punkt", [proj(el["center"]["lat"], el["center"]["lon"])]
    return None, None


def baue_orte(stadt):
    cfg = json.loads((CONTENT / "orte.json").read_text(encoding="utf-8"))
    daten = lade_json("orte.json")
    nach_name = defaultdict(list)
    nach_id = {}
    gebaeude = defaultdict(list)  # building-Wert → [(ringe, mitte, element)]
    if daten:
        for el in daten["elements"]:
            nach_id[f"{el['type']}/{el['id']}"] = el
            t = el.get("tags", {})
            n = t.get("name")
            if n:
                nach_name[n].append(el)
            if t.get("building") and el["type"] in ("way", "relation"):
                ringe = ringe_aus_element(el)
                if ringe:
                    gebaeude[t["building"]].append((ringe, innerer_punkt(ringe), el))
    else:
        log("!! data/raw/orte.json fehlt – nur Orte mit lat/lon werden übernommen")

    orte = []
    fehlend = []
    ids = set()
    for ort in cfg["orte"]:
        oid = ort["id"]
        if oid in ids:
            log(f"!! doppelte Orts-ID '{oid}' – übersprungen")
            continue
        ids.add(oid)
        eintrag = {
            "id": oid, "name": ort["name"], "kategorie": ort.get("kategorie", ""),
            "schwierigkeit": int(ort.get("schwierigkeit", 2)), "radius": int(ort.get("radius_m", 150)),
            "text": ort.get("text", ""),
        }
        if "lat" in ort and "lon" in ort:
            x, y = proj(float(ort["lat"]), float(ort["lon"]))
            eintrag.update(geomtyp="punkt", geom=[[x, y]], x=x, y=y, osm="")
            orte.append(eintrag)
            continue
        osm = ort.get("osm") or {}
        namen = [osm.get("name")] + osm.get("namen", [])
        kandidaten = [el for n in namen if n for el in nach_name.get(n, [])]
        if osm.get("suche"):
            # Unscharfe Suche: alle Objekte, deren Name den Ausdruck enthält
            muster = re.compile(osm["suche"], re.I)
            schon = {id(el) for el in kandidaten}
            kandidaten += [el for n, els in nach_name.items() if muster.search(n) for el in els if id(el) not in schon]
        gruppen = osm.get("tags") or [{}]
        if isinstance(gruppen, dict):
            gruppen = [gruppen]
        if osm.get("id"):
            # Manuell festgelegtes OSM-Objekt (Korrektur in orte.json)
            kandidaten = [nach_id[osm["id"]]] if osm["id"] in nach_id else []
            gruppen = [{}]
            if not kandidaten:
                log(f"   ! {ort['name']}: {osm['id']} fehlt in den Rohdaten – python3 tools/fetch_data.py orte_extra")
        gewaehlt = []
        for g in gruppen:
            gewaehlt = [el for el in kandidaten if passt(el.get("tags", {}), g)]
            if gewaehlt:
                break
        geoms = []
        for el in gewaehlt:
            typ, geo = element_geometrie(el)
            if typ:
                if typ == "flaeche":
                    mitte = innerer_punkt(geo)
                elif typ == "linie":
                    z = max(geo, key=laenge)
                    mitte = z[len(z) // 2]
                else:
                    mitte = geo[0]
                geoms.append((typ, geo, mitte, el))
        if not geoms:
            fehlend.append(ort["name"])
            continue
        # Bei mehreren Treffern: der Innenstadt am nächsten (Ursprung = Markt),
        # bevorzugt innerhalb der Stadtgrenze; Flächen vor Linien vor Punkten.
        def bewertung(g):
            typ, geo, (mx, my), el = g
            drin = stadt.enthaelt(mx, my)
            return (0 if drin else 1, math.hypot(mx, my))
        geoms.sort(key=bewertung)
        haupt = geoms[0]
        # Ein Ort kann in OSM aus mehreren Stücken bestehen (Kanal aus vielen Wegen,
        # Park aus Teilflächen). Alle Stücke gleicher Art, die zusammenhängen bzw.
        # höchstens 250 m auseinander liegen, werden zu einem Ort zusammengefasst.
        rang = {"flaeche": 0, "linie": 1, "punkt": 2}
        bester_typ = min((g for g in geoms if math.dist(g[2], haupt[2]) < 600), key=lambda g: rang[g[0]])[0]
        gleich = [g for g in geoms if g[0] == bester_typ]
        punkte_je = []
        for g in gleich:
            if g[0] == "punkt":
                punkte_je.append([g[2]])
            else:
                punkte_je.append([p for z in g[1] for p in dichte_punkte(z, 100)])
        gruppe = next(gr for gr in gruppieren(punkte_je, 250) if any(gleich[i] is haupt for i in gr)) \
            if haupt[0] == bester_typ else \
            min(gruppieren(punkte_je, 250), key=lambda gr: min(math.dist(gleich[i][2], haupt[2]) for i in gr))
        teile = [gleich[i] for i in gruppe]
        if bester_typ == "flaeche":
            geo = [r for g in teile for r in g[1]]
            x, y = innerer_punkt(geo)
        elif bester_typ == "linie":
            geo = [z for g in teile for z in g[1]]
            # Beschriftung/Mitte: Punkt in der Mitte des längsten Stücks
            z = max(geo, key=laenge)
            x, y = z[len(z) // 2]
        else:
            geo = [teile[0][1][0]]
            x, y = geo[0]
        el = teile[0][3]
        if osm.get("gebaeude"):
            # Korrektur: statt des gefundenen Objekts das Gebäude dieser Art in der Nähe nehmen
            # (z. B. Bahnhofsgebäude statt Bahnhofspunkt zwischen den Gleisen)
            # nur richtige Gebäude (ab 200 m²), keine Kioske oder Unterstände
            nah = [g for g in gebaeude.get(osm["gebaeude"], [])
                   if math.dist(g[1], (x, y)) < 350 and sum(abs(flaeche(r)) for r in g[0]) >= 200]
            if nah:
                geo = [r for g in nah for r in g[0]]
                bester_typ = "flaeche"
                x, y = innerer_punkt(geo)
                el = nah[0][2]
            else:
                log(f"   · {ort['name']}: kein Gebäude building={osm['gebaeude']} (ab 200 m²) in der Nähe "
                    f"– bleibt beim gefundenen Objekt ({bester_typ})")
        eintrag.update(geomtyp=bester_typ, geom=geo, x=x, y=y, osm=f"{el['type']}/{el['id']}")
        weit = [g for g in geoms if not any(g is t for t in teile) and math.dist(g[2], haupt[2]) > 1500]
        hinweis = f"  ({len(teile)} Stücke zusammengefasst)" if len(teile) > 1 else ""
        if weit:
            hinweis += f"  (+{len(weit)} weitere Treffer weiter weg ignoriert)"
        t = el.get("tags", {})
        merkmale = ", ".join(f"{k}={t[k]}" for k in ("place", "highway", "leisure", "tourism", "amenity",
                                                     "historic", "natural", "building", "railway", "landuse")
                             if k in t)
        log(f"   ✓ {ort['name']:<40} {bester_typ:<8} {eintrag['osm']:<22} {merkmale}{hinweis}")
        orte.append(eintrag)
    log(f"Orte: {len(orte)} übernommen, {len(fehlend)} nicht gefunden")
    for n in fehlend:
        log(f"   ✗ nicht gefunden: {n}")
    return orte


# ==========================================================================
# 5b. Flüsse und Kanäle automatisch als Orte
# ==========================================================================

def baue_fluesse(einst, stadt, vorhandene_namen):
    """Benannte Flüsse/Kanäle aus OSM werden zu Orten der Kategorie "Fluss".

    Gleichnamige Abschnitte werden zusammengefasst. Übernommen wird ein Gewässer,
    wenn es mindestens min_laenge_m innerhalb der Stadt verläuft und nicht schon
    in content/orte.json steht (z. B. Karl-Heine-Kanal)."""
    cfg = einst.get("fluesse", {})
    if not cfg.get("automatisch", True):
        return []
    daten = lade_json("natur.json")
    if not daten:
        return []
    ausschluss = re.compile(cfg.get("ausschluss", "^$"))
    gleiche = cfg.get("gleiche_namen", {})
    arten = ("river", "canal", "stream") if cfg.get("baeche", True) else ("river", "canal")
    nach_name = defaultdict(list)
    bach = defaultdict(lambda: True)  # True, solange nur Bach-Abschnitte (waterway=stream) gefunden wurden
    fluss = defaultdict(bool)          # True, sobald ein Abschnitt waterway=river ist (sonst Kanal)
    for el in daten["elements"]:
        t = el.get("tags", {})
        if el["type"] == "way" and t.get("waterway") in arten and t.get("name"):
            name = gleiche.get(t["name"], t["name"])
            nach_name[name] += geom_punkte(el.get("geometry"))
            if t["waterway"] != "stream":
                bach[name] = False
            if t["waterway"] == "river":
                fluss[name] = True
    orte = []
    for name, zuege in sorted(nach_name.items()):
        if name in vorhandene_namen or ausschluss.search(name):
            continue
        # Länge innerhalb der Stadt (Segmentmitten prüfen)
        in_stadt = 0.0
        for z in zuege:
            for a, b in zip(z, z[1:]):
                if stadt.enthaelt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2):
                    in_stadt += math.dist(a, b)
        if in_stadt < cfg.get("min_laenge_m", 1500):
            continue
        zuege = zusammenfuegen(zuege)
        if bach[name]:
            # Bäche sind nie "leicht": lange mittel, sonst schwer
            schw = 2 if in_stadt >= cfg.get("leicht_ab_m", 8000) else 3
        else:
            schw = 1 if in_stadt >= cfg.get("leicht_ab_m", 8000) else 2 if in_stadt >= cfg.get("mittel_ab_m", 3000) else 3
        if name in cfg.get("leicht", []):
            schw = 1
        # Beschriftungspunkt: Mitte des längsten Abschnitts innerhalb der Stadt
        innen = [p for z in zuege for p in z if stadt.enthaelt(*p)] or [zuege[0][0]]
        x, y = innen[len(innen) // 2]
        slug = re.sub(r"[^a-z0-9]+", "-", name.lower().replace("ß", "ss").replace("ä", "ae")
                      .replace("ö", "oe").replace("ü", "ue")).strip("-")
        orte.append({
            "id": f"fluss-{slug}", "name": name, "kategorie": "Bach" if bach[name] else "Fluss" if fluss[name] else "Kanal", "schwierigkeit": schw,
            "radius": int(cfg.get("radius_m", 60)), "text": "", "geomtyp": "linie",
            "geom": zuege, "x": x, "y": y, "osm": "",
        })
        art = "Bach" if bach[name] else "Fluss" if fluss[name] else "Kanal"
        log(f"   ✓ {name:<40} {art:<8} {in_stadt / 1000:.1f} km im Stadtgebiet, Schwierigkeit {schw}")
    log(f"Flüsse, Kanäle und Bäche automatisch: {len(orte)}")
    return orte


# ==========================================================================
# 5b. Wälder automatisch als Orte
# ==========================================================================

def baue_waelder(einst, stadt, vorhandene_namen):
    """Benannte Wälder aus OSM (landuse=forest, natural=wood) werden zu Orten der
    Kategorie "Wald". Gleichnamige Teilflächen werden zusammengefasst. Übernommen wird
    ein Wald, wenn mindestens min_flaeche_m2 davon im Stadtgebiet liegen und er nicht
    schon in content/orte.json steht (z. B. Rosental)."""
    cfg = einst.get("waelder", {})
    if not cfg.get("automatisch", True):
        return []
    daten = lade_json("natur.json")
    if not daten:
        return []
    ausschluss = re.compile(cfg.get("ausschluss", "^$"))
    nach_name = defaultdict(list)
    gesehen = set()
    for el in daten["elements"]:
        t = el.get("tags", {})
        name = t.get("name", "").strip()
        if not name or (el["type"], el["id"]) in gesehen:
            continue
        if t.get("landuse") != "forest" and t.get("natural") != "wood":
            continue
        gesehen.add((el["type"], el["id"]))
        ringe = ringe_aus_element(el)
        if ringe:
            nach_name[name].append(ringe)
    orte = []
    for name, teile in sorted(nach_name.items()):
        if name in vorhandene_namen or ausschluss.search(name):
            continue
        # nur Teilflächen, die im Stadtgebiet liegen
        innen = [r for r in teile if stadt.enthaelt(*innerer_punkt(r))]
        groesse = sum(abs(flaeche(ring)) for r in innen for ring in r)
        if groesse < cfg.get("min_flaeche_m2", 50000):
            continue
        schw = 1 if name in cfg.get("leicht", []) else 2 if groesse >= cfg.get("mittel_ab_m2", 500000) else 3
        ringe = [ring for r in innen for ring in r]
        x, y = innerer_punkt(max(innen, key=lambda r: sum(abs(flaeche(ring)) for ring in r)))
        slug = re.sub(r"[^a-z0-9]+", "-", name.lower().replace("ß", "ss").replace("ä", "ae")
                      .replace("ö", "oe").replace("ü", "ue")).strip("-")
        orte.append({
            "id": f"wald-{slug}", "name": name, "kategorie": "Wald", "schwierigkeit": schw,
            "radius": int(cfg.get("radius_m", 60)), "text": "", "geomtyp": "flaeche",
            "geom": ringe, "x": x, "y": y, "osm": "",
        })
        log(f"   ✓ {name:<40} {groesse / 10000:6.1f} ha im Stadtgebiet, Schwierigkeit {schw}")
    log(f"Wälder automatisch: {len(orte)}")
    return orte


# ==========================================================================
# 5b2. Kleingärten automatisch als Orte
# ==========================================================================

def kleingarten_name(name):
    """Kurzer Name für die Frage: ohne "KGV", "Kleingartenverein", "e.V.", Anlagen-Nummern und
    Anführungszeichen. 'KGV "Am Leinegraben" e.V.' → 'Am Leinegraben',
    'KGV "Nordstern" e.V., Anlage B' → 'Nordstern' (Anlagen gleichen Namens werden zusammengefasst)."""
    n = name.strip()
    vorsilbe = re.compile(r"^(KGV|KGA|KG|GV|Kleingärtnerverein|Kleingartenverein|Kleingartenanlage|Kleingartensparte|"
                          r"Gartenverein|Gartenanlage|Gartensparte)\b\.?\s*", re.I)
    while vorsilbe.search(n):
        n = vorsilbe.sub("", n, count=1)
    n = re.sub(r"[\s,]*[\[(]?\bAnlage\s+[\w-]+[\])]?\s*$", "", n)  # "[Anlage 1]", ", Anlage C1", "(Anlage I)"
    n = re.sub(r"\s*\be\.\s?V\.?,?", "", n)                          # "e.V." auch mitten im Namen
    n = re.sub(r"[\"„“”‚‘’]", "", n)
    n = re.sub(r"\s*/\s*", "/", n)
    n = re.sub(r"\s+", " ", n).strip(" ,-'")
    return n or name.strip()


def baue_kleingaerten(einst, stadt, vorhandene_namen):
    """Benannte Kleingartenanlagen aus OSM (landuse=allotments) werden zu Orten der
    Kategorie "Kleingarten". Gleichnamige Teilflächen werden zusammengefasst. Übernommen
    wird eine Anlage, wenn mindestens min_flaeche_m2 davon im Stadtgebiet liegen."""
    cfg = einst.get("kleingaerten", {})
    if not cfg.get("automatisch", True):
        return []
    daten = lade_json("natur.json")
    if not daten:
        return []
    ausschluss = re.compile(cfg.get("ausschluss", "^$"), re.I)
    nach_name = defaultdict(list)
    gesehen = set()
    for el in daten["elements"]:
        t = el.get("tags", {})
        name = t.get("name", "").strip()
        if not name or t.get("landuse") != "allotments" or (el["type"], el["id"]) in gesehen:
            continue
        gesehen.add((el["type"], el["id"]))
        kurz = kleingarten_name(name)
        if ausschluss.search(name) or ausschluss.search(kurz):
            continue
        ringe = ringe_aus_element(el)
        if ringe:
            nach_name[kurz].append(ringe)
    orte, ids = [], set()
    for name, teile in sorted(nach_name.items()):
        if name in vorhandene_namen:
            continue
        innen = [r for r in teile if stadt.enthaelt(*innerer_punkt(r))]
        groesse = sum(abs(flaeche(ring)) for r in innen for ring in r)
        if groesse < cfg.get("min_flaeche_m2", 10000):
            continue
        schw = 2 if groesse >= cfg.get("mittel_ab_m2", 100000) else 3
        x, y = innerer_punkt(max(innen, key=lambda r: sum(abs(flaeche(ring)) for ring in r)))
        slug = re.sub(r"[^a-z0-9]+", "-", name.lower().replace("ß", "ss").replace("ä", "ae")
                      .replace("ö", "oe").replace("ü", "ue")).strip("-")
        kennung, i = f"kleingarten-{slug}", 2
        while kennung in ids:  # verschiedene Namen können denselben Kurznamen ergeben
            kennung, i = f"kleingarten-{slug}-{i}", i + 1
        ids.add(kennung)
        orte.append({
            "id": kennung, "name": name, "kategorie": "Kleingarten", "schwierigkeit": schw,
            "radius": int(cfg.get("radius_m", 60)), "text": "", "geomtyp": "flaeche",
            "geom": [ring for r in innen for ring in r], "x": x, "y": y, "osm": "",
        })
    zaehler = defaultdict(int)
    for o in orte:
        zaehler[o["schwierigkeit"]] += 1
    log(f"Kleingärten automatisch: {len(orte)} (mittel {zaehler[2]}, schwer {zaehler[3]})")
    return orte


# ==========================================================================
# 5c. Kultur (Kinos, Theater, Kulturzentren, Museen) automatisch als Orte
# ==========================================================================

KULTUR_ART = {"cinema": "Kino", "theatre": "Theater", "concert_hall": "Theater", "arts_centre": "Kultur"}


def baue_kultur(einst, stadt, vorhandene):
    """Alle benannten Kinos, Theater, Kulturzentren und Museen aus data/raw/kultur.json.

    Übersprungen wird, was schon in der Orteliste steht – gleicher Name oder ein Ort
    im Umkreis von 120 m (z. B. "Gewandhaus zu Leipzig" neben dem Ort "Gewandhaus")."""
    cfg = einst.get("kultur", {})
    if not cfg.get("automatisch", True):
        return []
    daten = lade_json("kultur.json")
    if not daten:
        log("   (data/raw/kultur.json fehlt – python3 tools/fetch_data.py kultur)")
        return []
    ausschluss = re.compile(cfg.get("ausschluss", "^$"))
    namen = {o["name"].lower() for o in vorhandene}
    orte = []
    gesehen = set()
    for el in daten["elements"]:
        t = el.get("tags", {})
        name = t.get("name", "").strip()
        if not name or name.lower() in namen or name.lower() in gesehen or ausschluss.search(name):
            continue
        typ, geo = element_geometrie(el)
        if not typ:
            continue
        if typ == "flaeche":
            x, y = innerer_punkt(geo)
        elif typ == "linie":
            continue
        else:
            x, y = geo[0]
        if not stadt.enthaelt(x, y):
            continue
        if any(math.dist((x, y), (o["x"], o["y"])) < 120 for o in vorhandene + orte):
            continue
        kategorie = "Museum" if t.get("tourism") == "museum" else KULTUR_ART.get(t.get("amenity"), "Kultur")
        gesehen.add(name.lower())
        slug = re.sub(r"[^a-z0-9]+", "-", name.lower().replace("ß", "ss").replace("ä", "ae")
                      .replace("ö", "oe").replace("ü", "ue")).strip("-")
        orte.append({
            "id": f"kultur-{slug}", "name": name, "kategorie": kategorie,
            "schwierigkeit": int(cfg.get("schwierigkeit", 3)), "radius": int(cfg.get("radius_m", 60)),
            "text": "", "geomtyp": typ, "geom": geo, "x": x, "y": y, "osm": f"{el['type']}/{el['id']}",
        })
    zaehler = defaultdict(int)
    for o in orte:
        zaehler[o["kategorie"]] += 1
    log(f"Kultur automatisch: {len(orte)} {dict(zaehler)}")
    return orte


# ==========================================================================
# 6. Spieldaten schreiben
# ==========================================================================

def js(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def ringe_fuer_db(ringe, tol):
    aus = []
    for r in ringe:
        v = vereinfachen(r, tol)
        if len(v) >= 4:
            aus.append(flach(v))
    return aus


def zuege_fuer_db(zuege, tol):
    aus = []
    for z in zuege:
        v = flach(vereinfachen(z, tol))
        if len(v) >= 4:
            aus.append(v)
    return aus


# Toleranzen der vereinfachten Detailstufen in Metern (passend zu DETAILSTUFEN in web/js/karte.js)
DETAIL_TOLERANZEN = (4, 16)


def detailstufen(a, geschlossen):
    """Detailstufe je Punkt eines flachen Linienzugs [x0, y0, x1, y1, …] als Ziffernfolge:
    "2" bleibt auch bei 16 m Toleranz, "1" nur bei 4 m, "0" nur in voller Auflösung.

    Douglas-Peucker wählt unabhängig von der Toleranz dieselben Teilungspunkte, nur die Tiefe
    hängt davon ab. Ein Punkt bleibt also bei Toleranz t genau dann, wenn sein Abstand und die
    Abstände aller Teilungspunkte darüber größer als t sind. So reicht ein Durchlauf für alle Stufen."""
    n = len(a) // 2
    wert = [0.0] * n
    wert[0] = wert[-1] = math.inf
    stapel = [(0, n - 1, math.inf)]
    while stapel:
        i, j, oben = stapel.pop()
        if j - i < 2:
            continue
        ax, ay, bx, by = a[2 * i], a[2 * i + 1], a[2 * j], a[2 * j + 1]
        dx, dy = bx - ax, by - ay
        ll = dx * dx + dy * dy
        max_d, idx = -1.0, -1
        for k in range(i + 1, j):
            px, py = a[2 * k] - ax, a[2 * k + 1] - ay
            if ll:
                t = max(0.0, min(1.0, (px * dx + py * dy) / ll))
                px -= t * dx
                py -= t * dy
            d = px * px + py * py
            if d > max_d:
                max_d, idx = d, k
        w = min(math.sqrt(max_d), oben)
        wert[idx] = w
        stapel.append((i, idx, w))
        stapel.append((idx, j, w))
    fein, grob = DETAIL_TOLERANZEN
    return "".join("2" if w > grob else "1" if w > fein else "0" for w in wert)


def detailstufen_hinzu(spieldaten):
    """Ergänzt jede Linien- und Flächengeometrie um "stufen" (je Ring/Linienzug eine Ziffernfolge,
    siehe detailstufen). Die Karte vereinfacht damit ohne eigene Rechnung beim Laden."""
    def mit_stufen(el, geschlossen):
        el["stufen"] = [detailstufen(a, geschlossen) for a in el["geom"]]

    for h in spieldaten["hintergrund"]:
        mit_stufen(h, h["typ"] == "flaeche")
    for o in spieldaten["ortsteile"]:
        mit_stufen(o, True)
    for liste in ("strassen", "linien"):
        for el in spieldaten[liste]:
            mit_stufen(el, False)
    for o in spieldaten["orte"]:
        if o["geomtyp"] in ("flaeche", "linie"):
            mit_stufen(o, o["geomtyp"] == "flaeche")


def main():
    t0 = time.time()
    einst = json.loads((CONTENT / "einstellungen.json").read_text(encoding="utf-8"))
    rahmen = kartenrahmen()

    ortsteile, grenze, ot_grenzen, ot_quelle = baue_grenzen(einst)
    stadt = Stadt(ortsteile)
    flaechen, hlinien = baue_natur(einst)
    strassen, autobahnen = baue_strassen(einst, stadt)
    linien, haltestellen = baue_verkehr(einst, rahmen, stadt)
    orte = baue_orte(stadt)
    orte += baue_fluesse(einst, stadt, {o["name"] for o in orte})
    orte += baue_waelder(einst, stadt, {o["name"] for o in orte})
    orte += baue_kleingaerten(einst, stadt, {o["name"] for o in orte})
    orte += baue_kultur(einst, stadt, orte)

    stand = lade_json("stand.json") or {}
    quellen = [
        "Ortsteile und Stadtgrenze: " + ("Stadt Leipzig, Amt für Statistik und Wahlen – Datenlizenz Deutschland – Namensnennung – Version 2.0 (dl-de/by-2-0)"
                         if ot_quelle == "Stadt Leipzig" else "© OpenStreetMap-Mitwirkende (ODbL)"),
        "Gewässer, Grünflächen, Straßen, Linien, Haltestellen, Orte: © OpenStreetMap-Mitwirkende, "
        "Open Database License (ODbL) – openstreetmap.org/copyright",
    ]

    hintergrund = [
        # Stadtfläche = alle Ortsteile, Stadtgrenze = deren Außenkanten
        {"art": "stadt", "typ": "flaeche", "name": "Leipzig",
         "geom": [r for o in ortsteile for r in ringe_fuer_db(o["ringe"], 4)]},
        {"art": "stadtgrenze", "typ": "linie", "name": "Leipzig", "geom": zuege_fuer_db(grenze, 4)},
        # Innere Ortsteilgrenzen, jede nur einmal (die Karte zeichnet sie gestrichelt)
        {"art": "ortsteilgrenze", "typ": "linie", "name": "", "geom": zuege_fuer_db(ot_grenzen, 4)},
    ]
    for art, name, ringe in flaechen:
        g = ringe_fuer_db(ringe, 4 if art in ("wasser", "flussflaeche") else 6)
        if g:
            hintergrund.append({"art": art, "typ": "flaeche", "name": name, "geom": g})
    for art, name, zuege in hlinien:
        g = zuege_fuer_db(zuege, 5)
        if g:
            hintergrund.append({"art": art, "typ": "linie", "name": name, "geom": g})
    g = zuege_fuer_db(autobahnen, 6)
    if g:
        hintergrund.append({"art": "autobahn", "typ": "linie", "name": "", "geom": g})

    def orte_geom(o):
        if o["geomtyp"] == "flaeche":
            return ringe_fuer_db(o["geom"], 2)
        if o["geomtyp"] == "linie":
            return zuege_fuer_db(o["geom"], 2)
        return [flach(o["geom"])]

    def nummeriert(liste):
        return [{"id": i + 1, **el} for i, el in enumerate(liste)]

    spieldaten = {
        "meta": {
            "rahmen": [round(v) for v in rahmen],
            "stadtRahmen": [round(v) for v in stadt.rahmen],
            "datenstand": stand.get("geladen_am", ""),
            "quellen": quellen,
        },
        "hintergrund": hintergrund,
        "ortsteile": nummeriert(sorted(
            ({"nr": o["nr"], "name": o["name"], "schwierigkeit": o["schwierigkeit"],
              "x": round(o["mitte"][0]), "y": round(o["mitte"][1]), "geom": ringe_fuer_db(o["ringe"], 4)}
             for o in ortsteile), key=lambda o: o["name"])),
        "strassen": nummeriert(
            {"name": s["name"], "klasse": s["klasse"], "schwierigkeit": s["schwierigkeit"], "frage": s["frage"],
             "teile": s["teile"], "geom": zuege_fuer_db(s["zuege"], 3)} for s in strassen),
        "linien": nummeriert(
            {"art": l["art"], "ref": l["ref"], "schwierigkeit": l["schwierigkeit"],
             "haltestellen": l["halte_namen"], "geom": zuege_fuer_db(l["zuege"], 4)} for l in linien),
        "haltestellen": nummeriert(
            {"name": h["name"], "schwierigkeit": h["schwierigkeit"], "frage": h["frage"], "linien": h["linien"],
             "geom": [[round(c) for p in gruppe for c in p] for gruppe in h["orte"]]} for h in haltestellen),
        "orte": [
            {"id": o["id"], "name": o["name"], "kategorie": o["kategorie"], "schwierigkeit": o["schwierigkeit"],
             "radius_m": o["radius"], "x": round(o["x"]), "y": round(o["y"]), "geomtyp": o["geomtyp"],
             "geom": orte_geom(o), "text": o["text"]} for o in orte],
    }

    detailstufen_hinzu(spieldaten)

    # Erst in eine temporäre Datei schreiben, damit nie eine halbfertige Datei ausgeliefert wird
    DATEN_PFAD.parent.mkdir(parents=True, exist_ok=True)
    tmp = DATEN_PFAD.with_suffix(".tmp")
    tmp.write_bytes(gzip.compress(js(spieldaten).encode("utf-8"), compresslevel=9, mtime=0))
    tmp.replace(DATEN_PFAD)
    log(f"\nSpieldaten geschrieben: {DATEN_PFAD.relative_to(ROOT)} ({DATEN_PFAD.stat().st_size / 1e6:.1f} MB) "
        f"in {time.time() - t0:.0f} s")
    BERICHT_PFAD.parent.mkdir(parents=True, exist_ok=True)
    BERICHT_PFAD.write_text("\n".join(bericht_zeilen) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
