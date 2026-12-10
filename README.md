# Leipzig-Spiel

Browser-Lernspiel auf einer Karte von Leipzig: Wo liegt dieser Stadtteil, diese Straße,
Haltestelle, Linie oder Sehenswürdigkeit?

Jeden Tag gibt es eine Tagesrunde, die für alle gleich ist. Jede andere Runde hat
ebenfalls einen eigenen Link und ist teilbar.

## Starten

```bash
# Rohdaten aus OpenStreetMap und von der Stadt Leipzig nach data/raw/ fetchen.
# Das kann bis zu 30m dauern, je nach überlastung von OSM. 
python3 tools/fetch_data.py
python3 tools/build_data.py # baut web/data/leipzig.json.gz
python3 -m http.server 8000 --directory web
```

## Erweitern

| Was | Wo | Danach |
| --- | --- | --- |
| Orte hinzufügen oder korrigieren | `content/orte.json` | `build_data.py` (bei neuen OSM-Orten vorher `fetch_data.py orte`) |
| Schwierigkeit, Filter, automatisch übernommene Flüsse, Wälder, Kleingärten, Kultur | `content/einstellungen.json` | `build_data.py` |
| Neue Kategorie: Fragetext und Fragetyp | `ARTEN` in `web/js/config.js` | – |
| Fragetypen, Rundenaufbau, Toleranzen, Punkte, Voreinstellungen (auch der Tagesrunde) | `web/js/config.js` | – |
| Kartenfarben | `FARBEN` in `web/js/karte.js` | – |

### Orte

Ein Ort wird entweder in OpenStreetMap gesucht oder mit festen Koordinaten angelegt:

```json
{ "id": "zoo-leipzig", "name": "Zoo Leipzig", "kategorie": "Freizeit", "schwierigkeit": 1, "radius_m": 80,
  "osm": { "name": "Zoo Leipzig", "tags": [ { "tourism": "zoo" }, {} ] } }

{ "id": "unser-cafe", "name": "Unser Lieblingscafé", "kategorie": "Persönlich", "schwierigkeit": 2,
  "radius_m": 150, "lat": 51.3397, "lon": 12.3731, "text": "Hier haben wir uns kennengelernt." }
```

- `kategorie` bestimmt Fragetext und Fragetyp (`ARTEN` in `web/js/config.js`).
- `schwierigkeit`: 1 leicht bis 3 schwer. `radius_m`: Toleranz um den Punkt bzw. die Fläche.
- `text` (optional) erscheint nach der Antwort; solche Orte kommen bevorzugt dran.
- `osm.tags`: Merkmalsgruppen in Vorzugsreihenfolge (`"*"` = beliebiger Wert, `{}` = egal).
- Wird das falsche OSM-Objekt gefunden, hilft im `osm`-Block eines davon, danach `fetch_data.py orte_extra`:
  - `"id": "way/12345"`: genau dieses Objekt nehmen
  - `"suche": "Börse"`: Namensteil als regulärer Ausdruck, wenn der genaue Name unbekannt ist
  - `"gebaeude": "train_station"`: stattdessen das Gebäude dieser Art im Umkreis von 300 m nehmen

Welche Orte gefunden wurden, steht nach jedem Bau in `data/bericht.txt`.

## Daten

Ortsteile: Stadt Leipzig ([dl-de/by-2-0](https://www.govdata.de/dl-de/by-2-0)).
Alles Übrige: © [OpenStreetMap-Mitwirkende](https://www.openstreetmap.org/copyright) ([ODbL](https://opendatacommons.org/licenses/odbl/)).
