/*
 * Was liegt unter dem Mauszeiger? Während einer Frage nur das, was zur Frage passt;
 * auf dem Startbildschirm (modus "alles") das oberste benannte Objekt für das Namensschild.
 */
import { punktInRingen, naechsterPunkt, abstandZuRahmen } from "./geometrie.js";
import { ebeneDerKategorie } from "./arten.js";
import { LINIEN_ART } from "./spiel.js";

const GRUEN = ["park", "wald", "friedhof"];
const WASSER = ["wasser", "fluss", "bach", "flussflaeche"];
const HG_ART = { park: "Park", wald: "Wald", kleingarten: "Kleingarten", friedhof: "Friedhof",
  wasser: "Gewässer", fluss: "Fluss", bach: "Bach", flussflaeche: "Fluss" };

export class Treffersuche {
  constructor(daten, farben) {
    this.daten = daten;
    this.F = farben;
    const hg = daten.hintergrund;
    this.hg = {
      gruen: hg.filter((h) => h.typ === "flaeche" && GRUEN.includes(h.art)),
      kleingarten: hg.filter((h) => h.typ === "flaeche" && h.art === "kleingarten"),
      fluss: hg.filter((h) => h.art === "fluss" || (h.art === "bach" && h.name)),
      wasserflaechen: hg.filter((h) => h.art === "wasser" || h.art === "flussflaeche"),
    };
    const aufEbene = (e) => daten.orte.filter((o) => ebeneDerKategorie(o.kategorie) === e);
    this.sehenswertes = aufEbene("orte");
    this.bahnhofOrte = aufEbene("bahnhoefe");
    // Grün-Orte, die der Hintergrund nicht schon als benannte Fläche zeigt (Berge u. Ä.)
    const hgNamen = new Set(hg.filter((h) => h.name).map((h) => h.name));
    this.naturOrte = aufEbene("gruen").filter((o) => o.geomtyp !== "flaeche" || !hgNamen.has(o.name));
    this.orteNachName = new Map(daten.orte.map((o) => [o.name, o]));
    this.gruppen = hintergrundGruppen(hg);
    this.teilListen = new WeakMap(); // Liste → Teillisten, einmal gebildet statt bei jeder Mausbewegung
  }

  /** Teil einer festen Liste, einmal gebildet: "punktLinie" / "flaeche" (Orte) oder "benannt". */
  teil(liste, art) {
    let teile = this.teilListen.get(liste);
    if (!teile) this.teilListen.set(liste, (teile = {}));
    return (teile[art] ??= liste.filter(
      art === "benannt" ? (h) => h.name : art === "flaeche" ? (o) => o.geomtyp === "flaeche" : (o) => o.geomtyp !== "flaeche"));
  }

  /** → { art: "flaeche" | "linie" | "punkte" | "keine", el, farbe, gruppe?, name?, zuordnung? } oder null */
  bei(x, y, { tol, s, modus, opt }) {
    if (!modus) return null;
    const ctx = { x, y, tol, s, opt };
    let neu = modus.typ === "alles" ? this.alles(ctx) : this.passendZu(modus, ctx);
    // Fluss-, Wald- und Parkstücke: die ganze zusammenhängende Gruppe gleichen Namens
    if (neu && neu.el.art && neu.el.typ) neu.gruppe = this.gruppen.get(neu.el) || null;
    return neu;
  }

  passendZu(m, c) {
    const { opt } = c;
    const F = this.F;
    const ebene = m.typ === "ort" ? ebeneDerKategorie(m.kategorie) : null;
    if (m.typ === "ortsteil") return opt.ortsteilgrenzen ? this.flaeche(c, this.daten.ortsteile, F.ortsteilHover) : null;
    if ((m.typ === "haltestelle" && m.sbahn) || ebene === "bahnhoefe") return opt.bahnhoefe ? this.bahnhof(c) : null;
    if (m.typ === "haltestelle" || m.typ === "linie") {
      const halt = m.typ === "haltestelle" && opt.haltestellen && c.s > 0.35 && this.haltestelle(c, (h) => !h.sbahn);
      return halt || (opt.linien ? this.linie(c, this.daten.linien, F.linieHover) : null);
    }
    if (m.typ === "strasse") return this.linie(c, this.daten.strassen, F.strasseHover);
    if (m.typ !== "ort" || !opt[ebene]) return null;
    switch (ebene) {
      case "gruen":
        return this.flaeche(c, this.hg.gruen, F.parkHover) || this.ort(c, this.naturOrte, F.parkHover);
      case "kleingaerten":
        return this.flaeche(c, this.hg.kleingarten, F.parkHover);
      case "gewaesser":
        return this.linie(c, this.hg.fluss, F.wasserHover) || this.flaeche(c, this.hg.wasserflaechen, F.wasserHover);
      default:
        return this.ort(c, this.sehenswertes, F.orteHover);
    }
  }

  /** Reihenfolge: Haltestelle, Ort (Punkt/Linie), Nahverkehr, Straße, Ort (Fläche), benannte Fläche, Ortsteil. */
  alles(c) {
    const { opt } = c;
    const F = this.F;
    const mit = (t, name, zuordnung) => t && Object.assign(t, { name, zuordnung });
    const ortFarbe = (t) => {
      if (t) {
        t.farbe = { gruen: F.parkHover, kleingaerten: F.parkHover, gewaesser: F.wasserHover, bahnhoefe: F.linieHover }[
          ebeneDerKategorie(t.el.kategorie)] || F.orteHover;
      }
      return t;
    };

    const halt = this.haltestelle(c, (h) => (h.sbahn ? opt.bahnhoefe : opt.haltestellen && c.s > 0.35));
    if (halt) return mit(halt, halt.el.anzeigename, halt.el.sbahn ? "S-Bahnhof" : "Haltestelle");

    const ortPunkt = ortFarbe(this.linie(c, this.teil(this.daten.orte, "punktLinie"), F.orteHover));
    if (ortPunkt) return mit(alsPunkt(ortPunkt), ortPunkt.el.name, ortPunkt.el.kategorie);

    if (opt.linien) {
      const hier = this.daten.linien.filter((l) =>
        abstandZuRahmen(c.x, c.y, l.rahmen) <= c.tol && naechsterPunkt(c.x, c.y, l.geom, false).d <= c.tol);
      if (hier.length) {
        const sortiert = hier.sort((a, b) => a.ref.localeCompare(b.ref, "de", { numeric: true }));
        const refs = sortiert.map((l) => l.ref);
        return {
          art: "linie", el: sortiert[0], gruppe: sortiert, farbe: F.linieHover,
          schluessel: "linien|" + refs.join(","),
          name: (refs.length > 1 ? "Linien " : "Linie ") + refs.join(", "),
          zuordnung: [...new Set(sortiert.map((l) => LINIEN_ART[l.art]))].join(" und "),
        };
      }
    }

    const strasse = this.linie(c, this.daten.strassen, F.strasseHover);
    if (strasse) return mit(strasse, strasse.el.name, "Straße");

    const ortFlaeche = ortFarbe(this.flaeche(c, this.teil(this.daten.orte, "flaeche"), F.orteHover));
    if (ortFlaeche) return mit(ortFlaeche, ortFlaeche.el.name, ortFlaeche.el.kategorie);

    const benannt = (liste) => this.teil(liste, "benannt");
    let natur = null;
    if (opt.gewaesser) {
      natur = this.linie(c, benannt(this.hg.fluss), F.wasserHover)
        || this.flaeche(c, benannt(this.hg.wasserflaechen), F.wasserHover);
    }
    if (!natur && opt.gruen) natur = this.flaeche(c, benannt(this.hg.gruen), F.parkHover);
    if (!natur && opt.kleingaerten) natur = this.flaeche(c, benannt(this.hg.kleingarten), F.parkHover);
    if (natur) {
      const ort = this.orteNachName.get(natur.el.name);
      return mit(natur, natur.el.name, ort ? ort.kategorie : HG_ART[natur.el.art] || "");
    }

    const ortsteil = this.flaeche(c, this.daten.ortsteile, F.ortsteilHover);
    if (ortsteil) {
      // Name zeigen, aber nur hervorheben, wenn die Grenzen sichtbar sind
      if (!opt.ortsteilgrenzen) Object.assign(ortsteil, { art: "keine", schluessel: "ortsteil|" + ortsteil.el.name });
      return mit(ortsteil, ortsteil.el.name, "Stadtteil");
    }
    return null;
  }

  /** Nächstes Linien-Objekt innerhalb der Toleranz. */
  linie({ x, y, tol }, liste, farbe) {
    let best = tol, treffer = null;
    for (const el of liste) {
      if (abstandZuRahmen(x, y, el.rahmen) > best) continue;
      const n = naechsterPunkt(x, y, el.geom, false);
      if (n.d <= best) {
        best = n.d;
        treffer = { art: "linie", el, farbe };
      }
    }
    return treffer;
  }

  /** Kleinste Fläche, in der der Punkt liegt. */
  flaeche({ x, y }, liste, farbe) {
    let treffer = null, kleinste = Infinity;
    for (const el of liste) {
      if (abstandZuRahmen(x, y, el.rahmen) > 0 || !punktInRingen(x, y, el.geom)) continue;
      const g = (el.rahmen[2] - el.rahmen[0]) * (el.rahmen[3] - el.rahmen[1]);
      if (g < kleinste) {
        kleinste = g;
        treffer = { art: "flaeche", el, farbe };
      }
    }
    return treffer;
  }

  /** Ort als Punkt/Linie in der Nähe, sonst als Fläche unter dem Zeiger. */
  ort(c, orte, farbe) {
    return alsPunkt(this.linie(c, this.teil(orte, "punktLinie"), farbe))
      || this.flaeche(c, this.teil(orte, "flaeche"), farbe);
  }

  /** Haltestelle (alle Bahnsteige gleichen Namens); `passt(h)` filtert. */
  haltestelle({ x, y, tol }, passt) {
    let best = tol * 1.3, treffer = null;
    for (const h of this.daten.haltestellen) {
      if (!passt(h) || abstandZuRahmen(x, y, h.rahmen) > best) continue;
      for (const [hx, hy] of h.punkte) {
        const d = Math.hypot(hx - x, hy - y);
        if (d <= best) {
          best = d;
          treffer = { art: "punkte", el: h, punkte: h.punkte, farbe: this.F.linieHover };
        }
      }
    }
    return treffer;
  }

  bahnhof(c) {
    return this.haltestelle(c, (h) => h.sbahn) || this.ort(c, this.bahnhofOrte, this.F.linieHover);
  }
}

function alsPunkt(t) {
  if (t && t.el.geomtyp === "punkt") Object.assign(t, { art: "punkte", punkte: [[t.el.x, t.el.y]] });
  return t;
}

/**
 * Gleichnamige Hintergrund-Stücke derselben Sorte (Grün/Wasser), die höchstens 200 m
 * auseinander liegen, bilden eine Gruppe (Fluss aus vielen Abschnitten, Wald aus Teilflächen).
 * → Map(Stück → Gruppe)
 */
function hintergrundGruppen(hintergrund) {
  const sorte = (a) => ([...GRUEN, "kleingarten"].includes(a) ? "gruen" : WASSER.includes(a) ? "wasser" : null);
  const nachSchluessel = new Map();
  for (const h of hintergrund) {
    const so = sorte(h.art);
    if (!so || !h.name) continue;
    const k = so + "|" + h.name;
    if (!nachSchluessel.has(k)) nachSchluessel.set(k, []);
    nachSchluessel.get(k).push(h);
  }
  const abstand = (a, b) => Math.hypot(
    Math.max(0, a.rahmen[0] - b.rahmen[2], b.rahmen[0] - a.rahmen[2]),
    Math.max(0, a.rahmen[1] - b.rahmen[3], b.rahmen[1] - a.rahmen[3]));
  const ergebnis = new Map();
  for (const liste of nachSchluessel.values()) {
    // Union-Find über die Begrenzungsrahmen
    const eltern = liste.map((_, i) => i);
    const finde = (i) => (eltern[i] === i ? i : (eltern[i] = finde(eltern[i])));
    for (let i = 0; i < liste.length; i++) {
      for (let j = i + 1; j < liste.length; j++) {
        if (abstand(liste[i], liste[j]) <= 200) eltern[finde(i)] = finde(j);
      }
    }
    const gruppen = new Map();
    liste.forEach((h, i) => {
      const w = finde(i);
      if (!gruppen.has(w)) gruppen.set(w, []);
      gruppen.get(w).push(h);
    });
    for (const g of gruppen.values()) for (const h of g) ergebnis.set(h, g);
  }
  return ergebnis;
}
