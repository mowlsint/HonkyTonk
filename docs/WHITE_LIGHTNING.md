# White Lightning und manueller Rechercheauftrag

Beide Editoren verwenden lokal White Lightning Core **1.0.0** mit identischen Dateien. white-lightning/core-manifest.json enthält die Prüfsummen und den Ursprung in Toolz. Die Kernlogik wird dort entwickelt. white-lightning-ui.js verbindet die Rohdaten mit dem HonkyTonk-Editor. report-contract.js enthält den gemeinsamen manuellen Auftrag und die JSON-Prüfung.

## Import und Migration

MSG/EML und Weiterleitungen, DataMinr/First Alert/Talkwalker, PDF, DOCX, TXT, Markdown, HTML, CSV/TSV, JSON/JSONL sowie kompatible VoodooWhiskers- und Magic-Paws-Rohdaten werden lokal verarbeitet. Alte White-Lightning-Bundles v1 bleiben lesbar. Der separate direkte Magic-Paws-Import in Abschnitt 02a bleibt als eigener redaktioneller Eingang verfügbar.

Zeitrollen werden in eigenen Feldern geführt. Original-URLs folgen der einzelnen Meldung. Unklare Quelle, unklarer Datumsbezug und technischer Kontext bleiben prüfbar. Quellentyp und Verifizierung stehen getrennt. Versand- und Exportdaten werden nicht als Ereignisdatum eingesetzt. Dubletten bewahren ihre Herkunft. Unabhängige Berichte und Updates bleiben im Bestand. Der Prüfbestand lässt sich als JSON lokal exportieren.

Der bisherige Schalter für die Rohdatenarchivierung in index2 erstellt nun einen lokalen Download. Der getrennte Automatik-Controller lehnt gekennzeichnete White-Lightning-Rohdaten ab. Recherche-, Freigabe-, Archiv- und Versandfunktionen für publizierbare Berichte verwenden weiterhin die bestehenden Schnittstellen. Karten benötigen für die Hintergrundkarte gegebenenfalls den bereits eingebundenen Kartendienst.

## Prompt und Bericht

Die Profile Kompakt, Standard und Vertieft beginnen bei 20, 40 und 80 Suchabfragen. Quellenöffnungen und Nachrecherchen sind separat einstellbar. Das sind Vorgaben für die manuelle ChatGPT-Recherche. Die App prüft die Struktur beim Import. Nach dem Data Freeze geht der Auftrag mit dem vorhandenen Bestand in Analyse und Produktion. Teilabdeckung wird im zweisprachigen JSON angegeben.

Das Top-Level bleibt meta, items und discarded. Die optionale Ergänzung von event_date, publication_date, event_at und published_at bewahrt belegte Datumsrollen. Der Editor meldet Typfehler, widersprüchliche Zeitrollen, ungültige Kartenpunkte, Quellenfehler, falsche Zähler und problematische Überschneidungen. Die Formatierung repariert sicher erkennbare JSON-Verpackung und überzählige Kommata. Eine gültige Null-Lage bleibt eine leere Meldungsliste mit Abdeckungsangaben. index2 übernimmt weiterhin die zweisprachige Gesamtlage und Prioritäten.

## Prüfen und synchronisieren

- Die kanonische Kopie aus einem Toolz-Checkout mit "node white-lightning/sync-core.mjs sync ../HonkyTonk/white-lightning" übernehmen.
- "npm test" prüft die lokalen Prüfsummen, 33 gemeinsame synthetische Regressionen und die HonkyTonk-Tests.
- "npm run build:cloudflare-pages", "npm run check:cloudflare-worker", "npm run test:cloudflare-runtime" und "npm run test:browser" prüfen Build, Worker und die Browser-/Ausgabewege.
- Bei lokalen Offline-Kopien den Ordner white-lightning neben index.html oder index2.html mitführen. PDF benötigt eine Textebene. Sonderformate, nicht lesbare Scans und unklare Mailgrenzen erfordern lokale manuelle Sichtung. Die PDF.js- und DOCX-Bibliotheken führen keine KI-Aufrufe aus.
