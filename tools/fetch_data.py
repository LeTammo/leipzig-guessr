#!/usr/bin/env python3
"""
Lädt alle Rohdaten für das Leipzig-Spiel herunter und legt sie in data/raw/ ab.

Aufruf (im Projektordner):

    python3 tools/fetch_data.py            # alles laden, was noch fehlt
    python3 tools/fetch_data.py orte       # einzelne Teile neu laden
    python3 tools/fetch_data.py orte_extra # nur die manuellen Korrekturen aus orte.json nachladen
    python3 tools/fetch_data.py --alle     # alles neu laden

Teile: ortsteile, natur, strassen, verkehr, orte, kultur, orte_extra (Ersatz für Ortsteile: grenzen)

Braucht nur Python 3 und curl. Die Overpass API ist ein geteilter Dienst: Das Skript
wartet zwischen den Abfragen und versucht es bei Überlastung erneut.
"""

import json
import re
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
ORTE_DATEI = ROOT / "content" / "orte.json"

# Kartenausschnitt (Süd, West, Nord, Ost): Leipzig plus etwas Umland,
# damit z. B. Cospudener See, Kulkwitzer See und der Flughafen mit drauf sind.
BBOX = (51.19, 12.15, 51.48, 12.62)
BBOX_STR = ",".join(str(v) for v in BBOX)

# Fläche der Stadt Leipzig (kreisfreie Stadt = admin_level 6)
STADT = 'area["boundary"="administrative"]["admin_level"="6"]["name"="Leipzig"]->.lz;'

# Hauptserver zuerst und am häufigsten, die anderen als Ausweichserver
OVERPASS_SERVER = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]

ORTSTEILE_URL = (
    "https://static.leipzig.de/fileadmin/mediendatenbank/leipzig-de/Stadt/"
    "02.1_Dez1_Allgemeine_Verwaltung/12_Statistik_und_Wahlen/Geodaten/"
    "Ortsteile_Leipzig_UTM33N.json"
)

USER_AGENT = "leipzig-spiel-datenimport/1.0 (privates Lernspiel)"


# --------------------------------------------------------------------------
# Overpass-Abfragen. Jede Abfrage landet in data/raw/<name>.json
# --------------------------------------------------------------------------

ABFRAGEN = {
    # Nur als Ersatz, falls die städtische Ortsteil-Datei nicht ladbar ist:
    # Stadtgrenze (admin_level 6) und Ortsteile (admin_level 10) aus OSM.
    "grenzen": f"""
[out:json][timeout:300];
{STADT}
(
  relation["boundary"="administrative"]["admin_level"="6"]["name"="Leipzig"];
  relation["boundary"="administrative"]["admin_level"="10"](area.lz);
);
out geom;
""",

    # Kultur: Kinos, Theater, Kulturzentren, Konzerthäuser und Museen in Leipzig
    # (werden von build_data.py automatisch als Orte übernommen)
    "kultur": f"""
[out:json][timeout:300];
{STADT}
(
  nwr["amenity"~"^(cinema|theatre|arts_centre|concert_hall)$"]["name"](area.lz);
  nwr["tourism"="museum"]["name"](area.lz);
);
out geom;
""",

    # Gewässer, Parks, Wald, Kleingärten, Friedhöfe und Bahnstrecken im Kartenausschnitt
    "natur": f"""
[out:json][timeout:600][maxsize:1073741824][bbox:{BBOX_STR}];
(
  way["natural"="water"];
  relation["natural"="water"];
  way["waterway"~"^(river|canal)$"];
  way["waterway"="stream"]["name"];
  way["leisure"="park"];
  relation["leisure"="park"];
  way["landuse"="forest"];
  relation["landuse"="forest"];
  way["natural"="wood"];
  relation["natural"="wood"];
  way["landuse"="allotments"];
  relation["landuse"="allotments"];
  way["landuse"="cemetery"];
  relation["landuse"="cemetery"];
  way["amenity"="grave_yard"];
  way["railway"="rail"]["usage"~"^(main|branch)$"];
  way["aeroway"="runway"];
);
out geom;
""",

    # Alle benannten Straßen in Leipzig (+ Autobahnen im Ausschnitt fürs Kartenbild)
    "strassen": f"""
[out:json][timeout:600][maxsize:1073741824];
{STADT}
(
  way["highway"~"^(trunk|primary|secondary|tertiary|unclassified|residential|living_street|pedestrian|road|service)$"]["name"](area.lz);
  way["highway"~"^(motorway|trunk)$"]({BBOX_STR});
);
out geom;
""",

    # Straßenbahn-, Bus- und S-Bahn-Linien samt Haltestellen
    "verkehr": f"""
[out:json][timeout:600][maxsize:1073741824];
{STADT}
(
  relation["type"="route"]["route"="tram"](area.lz);
  relation["type"="route"]["route"="bus"](area.lz);
  relation["type"="route"]["route"~"^(train|light_rail)$"]["ref"~"^S ?[0-9]"](area.lz);
)->.linien;
.linien out geom;
node(r.linien)->.knoten;
.knoten out;
way(r.linien)["public_transport"="platform"]->.bahnsteige;
.bahnsteige out center;
(
  relation(bn.knoten)["public_transport"="stop_area"];
  relation(bw.bahnsteige)["public_transport"="stop_area"];
)->.bereiche;
.bereiche out;
relation(br.linien)["type"="route_master"];
out;
""",
}


def orte_namen():
    """Alle OSM-Namen aus content/orte.json (für die Orte-Abfrage)."""
    orte = json.loads(ORTE_DATEI.read_text(encoding="utf-8"))["orte"]
    namen = set()
    for ort in orte:
        osm = ort.get("osm")
        if not osm:
            continue
        for n in [osm.get("name")] + osm.get("namen", []):
            if n:
                namen.add(n)
    return sorted(namen)


def orte_abfrage(namen):
    """Overpass-Abfrage für eine Gruppe von Orts-Namen.

    Für jeden Namen werden alle Objekte mit genau diesem Namen im
    Kartenausschnitt geholt. Welches Objekt am Ende passt, entscheidet
    tools/build_data.py anhand der Merkmale in orte.json.
    """
    teile = []
    for n in namen:
        n_esc = n.replace("\\", "\\\\").replace('"', '\\"')
        teile.append(f'  nwr["name"="{n_esc}"]({BBOX_STR});')
    return "[out:json][timeout:300];\n(\n" + "\n".join(teile) + "\n);\nout geom;\n"


def orte_extra_abfrage():
    """Zusatz-Abfrage für manuelle Korrekturen in orte.json.

    * "osm": {"id": "way/123"}         → genau dieses Objekt holen
    * "osm": {..., "suche": "Börse"}   → alle Objekte, deren Name den Ausdruck enthält
    * "osm": {..., "gebaeude": "train_station"} → Gebäude dieser Art im Umkreis
      von 300 m um die gefundenen Objekte holen (z. B. das Bahnhofsgebäude statt
      des Bahnhofspunkts zwischen den Gleisen)
    Gibt None zurück, wenn es nichts zu holen gibt.
    """
    orte = json.loads(ORTE_DATEI.read_text(encoding="utf-8"))["orte"]
    teile = []
    for ort in orte:
        osm = ort.get("osm") or {}
        oid = osm.get("id")
        if oid:
            typ, nr = oid.split("/")
            teile.append(f"  {typ}({int(nr)});")
        if osm.get("suche"):
            # Unscharfe Suche: Name enthält den Ausdruck (Groß-/Kleinschreibung egal)
            such = osm["suche"].replace("\\", "\\\\").replace('"', '\\"')
            teile.append(f'  nwr["name"~"{such}",i]({BBOX_STR});')
        if osm.get("gebaeude"):
            art = osm["gebaeude"].replace('"', "")
            for n in [osm.get("name")] + osm.get("namen", []):
                if not n:
                    continue
                n_esc = n.replace("\\", "\\\\").replace('"', '\\"')
                teile.append(f'  nwr["name"="{n_esc}"]({BBOX_STR})->.k;')
                teile.append(f'  way(around.k:300)["building"="{art}"];')
                teile.append(f'  relation(around.k:300)["building"="{art}"];')
    if not teile:
        return None
    return "[out:json][timeout:300];\n(\n" + "\n".join(teile) + "\n);\nout geom;\n"


def orte_extra_laden():
    """Lädt die Zusatz-Objekte und fügt sie in data/raw/orte.json ein."""
    abfrage = orte_extra_abfrage()
    if not abfrage:
        return True
    if not overpass("orte_extra", abfrage, leer_ok=True):
        return False
    ziel = RAW / "orte.json"
    daten = json.loads(ziel.read_text(encoding="utf-8")) if ziel.exists() else {"elements": []}
    gesehen = {(e["type"], e["id"]) for e in daten["elements"]}
    neu = 0
    for el in json.loads((RAW / "orte_extra.json").read_text(encoding="utf-8")).get("elements", []):
        if (el["type"], el["id"]) not in gesehen:
            gesehen.add((el["type"], el["id"]))
            daten["elements"].append(el)
            neu += 1
    ziel.write_text(json.dumps(daten, ensure_ascii=False), encoding="utf-8")
    print(f"   orte_extra: {neu} zusätzliche Objekte in orte.json übernommen")
    return True


def orte_laden(gruppe=25):
    """Lädt die Orte in kleinen Portionen (große Abfragen scheitern öfter) und fügt sie zusammen."""
    namen = orte_namen()
    alle, gesehen = [], set()
    for i in range(0, len(namen), gruppe):
        teil = f"orte_teil{i // gruppe + 1}"
        if i:
            time.sleep(5)
        if not overpass(teil, orte_abfrage(namen[i:i + gruppe]), leer_ok=True):
            return False
        pfad = RAW / f"{teil}.json"
        for el in json.loads(pfad.read_text(encoding="utf-8")).get("elements", []):
            if (el["type"], el["id"]) not in gesehen:
                gesehen.add((el["type"], el["id"]))
                alle.append(el)
        pfad.unlink()
        (RAW / f"{teil}.overpassql").unlink()
    (RAW / "orte.json").write_text(json.dumps({"elements": alle}, ensure_ascii=False), encoding="utf-8")
    print(f"   orte: zusammen {len(alle)} Objekte")
    time.sleep(5)
    return orte_extra_laden()


# --------------------------------------------------------------------------
# Hilfsfunktionen
# --------------------------------------------------------------------------

def curl(args, ziel):
    """Ruft curl auf und schreibt die Antwort nach `ziel`. Gibt den HTTP-Status zurück."""
    tmp = ziel.with_suffix(ziel.suffix + ".part")
    cmd = ["curl", "-sS", "-L", "--compressed", "-A", USER_AGENT,
           "-o", str(tmp), "-w", "%{http_code}"] + args
    res = subprocess.run(cmd, capture_output=True, text=True)
    status = res.stdout.strip()[-3:] if res.stdout else "000"
    if res.returncode != 0:
        print("   curl-Fehler:", res.stderr.strip())
        status = "000"
    if status == "200":
        tmp.replace(ziel)
    elif tmp.exists():
        tmp.unlink()
    return status


def overpass(name, abfrage, leer_ok=False):
    ziel = RAW / f"{name}.json"
    abfrage_datei = RAW / f"{name}.overpassql"
    abfrage_datei.write_text(abfrage, encoding="utf-8")
    for versuch in range(8):
        server = OVERPASS_SERVER[versuch % len(OVERPASS_SERVER)]
        print(f" → {name}: Abfrage an {server} (Versuch {versuch + 1}) …", flush=True)
        t0 = time.time()
        status = curl(["--max-time", "900", "--data-urlencode", f"data@{abfrage_datei}", server], ziel)
        if status == "200":
            # Manche Server liefern Fehlerseiten mit Status 200, Overpass selbst
            # meldet Fehler im "remark"-Feld. Beides zählt als Fehlversuch.
            text = ziel.read_text(encoding="utf-8", errors="replace")
            try:
                daten = json.loads(text)
            except ValueError:
                # Fehlermeldung aus der HTML-Seite von Overpass herausziehen
                m = re.search(r"Error</strong>:?\s*(.*?)</p>", text, re.S)
                grund = m.group(1) if m else text[:200]
                print("   Server-Fehler:", " ".join(re.sub(r"<[^>]+>", "", grund).split())[:200])
                ziel.unlink()
                daten = None
            if daten is not None:
                bemerkung = daten.get("remark", "")
                if "error" in bemerkung.lower() or "timed out" in bemerkung.lower():
                    print("   Overpass-Hinweis:", bemerkung)
                    ziel.unlink()
                elif not daten.get("elements") and not leer_ok:
                    print("   Antwort enthält keine Objekte.")
                    ziel.unlink()
                else:
                    mb = ziel.stat().st_size / 1e6
                    print(f"   ok: {len(daten.get('elements', []))} Objekte, {mb:.1f} MB, {time.time() - t0:.0f} s")
                    return True
        else:
            print(f"   HTTP {status}")
        warte = min(30 * (versuch + 1), 120)
        print(f"   warte {warte} s und versuche es erneut …")
        time.sleep(warte)
    print(f"!! {name} konnte nicht geladen werden.")
    return False


def ortsteile():
    ziel = RAW / "ortsteile_stadt.json"
    print(" → ortsteile: Datei der Stadt Leipzig …", flush=True)
    status = curl(["--max-time", "300", ORTSTEILE_URL], ziel)
    if status == "200":
        try:
            n = len(json.loads(ziel.read_text(encoding="utf-8"))["features"])
            print(f"   ok: {n} Ortsteile")
            return True
        except Exception as e:  # noqa: BLE001
            print("   Datei unlesbar:", e)
            ziel.unlink()
    else:
        print(f"   HTTP {status} – es werden stattdessen die OSM-Ortsteile aus 'grenzen' verwendet.")
    return False


def brauchbar(pfad):
    """True, wenn die Datei existiert und gültiges JSON mit Inhalt ist."""
    try:
        d = json.loads(pfad.read_text(encoding="utf-8"))
        return bool(d.get("elements") or d.get("features"))
    except (OSError, ValueError, AttributeError):
        return False


def main():
    RAW.mkdir(parents=True, exist_ok=True)
    # Ohne Argumente: alle Teile laden, die noch fehlen. Mit Argumenten: genau
    # diese Teile (neu) laden. "--alle" lädt alles neu.
    # "grenzen" (OSM-Ortsteile) wird nur gebraucht, falls die Datei der Stadt
    # nicht ladbar ist – die Stadtgrenze ergibt sich aus den Ortsteilen.
    alle = ["ortsteile", "natur", "strassen", "verkehr", "orte", "kultur"]
    args = [a for a in sys.argv[1:] if a != "--alle"]
    if args:
        teile = args
    elif "--alle" in sys.argv:
        teile = alle
    else:
        dateiname = {"ortsteile": "ortsteile_stadt.json"}
        teile = [t for t in alle if not brauchbar(RAW / dateiname.get(t, f"{t}.json"))]
        for t in alle:
            if t not in teile:
                print(f" ✓ {t}: schon vorhanden (neu laden mit: python3 tools/fetch_data.py {t})")
    ok = True
    for i, teil in enumerate(teile):
        if i:
            time.sleep(10)  # Overpass schonen
        if teil == "ortsteile":
            ortsteile()
        elif teil == "orte":
            ok &= orte_laden()
        elif teil == "orte_extra":
            ok &= orte_extra_laden()
        elif teil in ABFRAGEN:
            ok &= overpass(teil, ABFRAGEN[teil])
        else:
            print("Unbekannter Teil:", teil)
            ok = False
    (RAW / "stand.json").write_text(
        json.dumps({"geladen_am": time.strftime("%Y-%m-%d %H:%M")}, ensure_ascii=False), encoding="utf-8")
    print("\nFertig." if ok else "\nFertig, aber mit Fehlern (siehe oben).")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
