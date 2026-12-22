# LeipzigGuessr

Browser-Lernspiel auf einer Karte von Leipzig: Wo liegt dieser Stadtteil, diese Straße,
Haltestelle, Linie oder Sehenswürdigkeit?

Jeden Tag gibt es eine Tagesrunde, die für alle gleich ist. Jede andere Runde hat
ebenfalls einen eigenen Link und ist teilbar.

Wer dieselbe Runde spielt, spielt miteinander: Nach jeder Antwort sieht man, wo die anderen
getippt haben, und in der Auswertung gibt es eine Rangliste. Neue Antworten erscheinen live.

## Starten

```bash
# Rohdaten aus OpenStreetMap und von der Stadt Leipzig nach data/raw/ fetchen.
# Das kann bis zu 30m dauern, je nach überlastung von OSM. 
python3 tools/fetch_data.py
python3 tools/build_data.py # baut web/data/leipzig.json.gz
npm start                   # Node ≥ 22.13, keine Abhängigkeiten: http://127.0.0.1:8000
npm start -- --port 9000    # anderer Port (oder PORT=9000 npm start)
npm test
```

Ohne Server (`python3 -m http.server 8000 --directory web`) läuft das Spiel weiter, nur ohne
Mitspieler: Runden und Antworten bleiben dann im Browser.

## Eigene Runden und Verlauf

- Die Rundenwahl zeigt je Fragetyp, wie viele Fragen es gibt. Straßen und Gewässer lassen sich nach Länge eingrenzen
  (Stufen: `LAENGEN` in `web/js/config.js`), der Nahverkehr nach Tram, Bus und S-Bahn; die Auswahl steckt mit im Link.
  Getrennte Fahrbahnen zählen einmal, bei Seen gilt die größte Ausdehnung (`web/js/laenge.js`).
- „Alle Runden ansehen“ zeigt den ganzen Verlauf. Aus einer Auswertung dort blättert man direkt zur nächsten.

## Leistung

`web/js/profil.js` wählt nach Gerät, wie viel Karte im Voraus gezeichnet wird: kräftige PCs die ganze Stadt in mehreren
Maßstäben (rund 450 MB), schwächere nur die groben, Handys nur das Sichtbare. Von Hand umstellen: Kartenebenen →
Leistung. Mit `?debug` in der Adresse einer Runde erscheinen Messwerte.

## Mehrspieler

`server/` ist ein kleiner Node-Server ohne Abhängigkeiten (`node:http`, `node:sqlite`). Er liefert
`web/` aus und stellt die API bereit (Übersicht in `server/app.mjs`).

- **Spieler**: Beim ersten Besuch wählt man einen Namen; Namen sind eindeutig (ohne Groß/Klein).
  Gibt man auf einem anderen Gerät denselben Namen ein, spielt man dort als derselbe Spieler weiter
  (nach einer Rückfrage „Bist du das wirklich?“ mit der Zahl der gespielten Runden). Über „ändern“
  wechselt man ohne Rückfrage. Kennwörter gibt es bewusst nicht – gedacht für einen kleinen Kreis.
  Das Gerät wird an einem Token im Cookie (HttpOnly) wiedererkannt, je Gerät eine Sitzung.
- **Runden**: Beim ersten Öffnen legt der Server die Fragen einer Runde fest und speichert sie mit stabilen
  Schlüsseln (Name bzw. Art und Nummer, siehe `frageSchluessel` in `web/js/spiel.js`). Wird
  `build_data.py` neu ausgeführt, bleiben laufende Runden deshalb gleich.
- **Antworten**: Je Frage zählt die erste Antwort. Die Punkte rechnet der Server mit derselben Logik wie
  der Browser (`auswerten`). Antworten anderer bekommt man nur zu Fragen, die man selbst schon beantwortet hat.
- **Live**: Wer eine Runde offen hat, hält eine Server-Sent-Events-Verbindung. Bei jeder Antwort, jedem
  Beitritt, jeder Umbenennung und wenn jemand kommt oder geht, bekommt man den neuen Stand. Daraus
  entstehen „Ben denkt gerade nach“, „Anna hat das Spiel geschlossen“ (erst nach einigen Sekunden, damit
  Neuladen nicht zählt) und in der Auswertung die Meldung „Ben hat geguesst“. Die Startseite schaut der
  Tagesrunde zu, ohne selbst als anwesend zu zählen.
- **Neu laden** macht dort weiter, wo man war: bei der Frage (samt gesetztem Tipp und Kartenausschnitt), bei
  der Rückmeldung zur letzten Antwort oder in der Auswertung. Fehlt die Verbindung, werden Antworten
  zwischengespeichert und nachgereicht.

Optionen gibt es als Kommandozeilenoption (`npm start -- --port 9000`) oder als Umgebungsvariable;
die Kommandozeile gewinnt.

| Option | Umgebungsvariable | Standard | |
| --- | --- | --- | --- |
| `--port` | `PORT` | `8000` | |
| `--host` | `HOST` | `127.0.0.1` | `0.0.0.0` für Zugriff aus dem Netz |
| `--db` | `DB` | `var/spiel.db` | SQLite-Datei (WAL); zum Sichern reicht `sqlite3 var/spiel.db ".backup sicherung.db"` |
| `--proxy` | `PROXY=1` | – | hinter Caddy/nginx: `X-Forwarded-For` und `-Proto` auswerten (sichere Cookies) |

Betrieb hinter einem Reverse Proxy mit HTTPS, z. B. mit Caddy:

```
spiel.example.de {
  reverse_proxy 127.0.0.1:8000   # bzw. der Port aus --port
}
```

Bei nginx für `/api/` zusätzlich `proxy_buffering off;` und `proxy_read_timeout 1h;`, damit die
Live-Verbindung nicht gepuffert oder getrennt wird.

## Erweitern

| Was | Wo | Danach |
| --- | --- | --- |
| Orte hinzufügen oder korrigieren | `content/orte.json` | `build_data.py` (bei neuen OSM-Orten vorher `fetch_data.py orte`) |
| Schwierigkeit, Filter, automatisch übernommene Flüsse, Wälder, Kleingärten, Kultur | `content/einstellungen.json` | `build_data.py` |
| Neue Kategorie: Fragetext und Fragetyp | `ARTEN` in `web/js/config.js` | – |
| Fragetypen, Rundenaufbau, Toleranzen, Punkte, Voreinstellungen (auch der Tagesrunde) | `web/js/config.js` | – |
| Kartenfarben | `FARBEN` in `web/js/karte.js` | – |
| Farben der Mitspieler, Namensregeln | `web/js/spieler.js` | – |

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
