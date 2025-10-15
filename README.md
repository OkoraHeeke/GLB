## GLB Kompressor (unter 1 MB)

Ein Toolset (CLI + Web-UI) zum automatischen Komprimieren von `.glb`-Dateien unter ein konfigurierbares Ziel (Standard: 1 MB). Es kombiniert Textur-Downscaling (WebP/AVIF), Attribut-Quantisierung und Draco-Kompression — iterativ, bis das Ziel erreicht ist oder keine sinnvolle Verkleinerung mehr möglich ist.

### Features
- Iterative Kompression mit automatischer Eskalation der Parameter
- Web-UI (Datei-Upload, Batch-Upload mehrerer `.glb`, Download als ZIP)
- CLI für Skripting/Automatisierung
- Draco (Geometrie), WebP/AVIF (Texturen), Quantisierung (KHR_mesh_quantization)
- Sicherheitsabbruch, wenn keine weitere Verkleinerung erzielt wird

### Voraussetzungen
- Node.js 18+ (ESM, Sharp, native Module)

### Installation
1. Repository/Ordner bereitstellen (dieses Projekt).
2. Abhängigkeiten sind in `package.json` definiert; wurden bereits installiert. Falls nötig:
   ```bash
   npm install
   ```

### Quickstart: Web-UI
- Server starten und UI öffnen:
  ```bash
  npm run serve
  # Browser: http://localhost:3000
  ```
- Optional anderer Port (PowerShell):
  ```powershell
  $env:PORT=4000; npm run serve
  ```
- Einzel-Upload: Eine `.glb` auswählen → Download der komprimierten `.glb`.
- Batch-Upload: Mehrere `.glb` auswählen → Download eines ZIP mit allen komprimierten Ausgaben.

### Quickstart: CLI
```bash
npm run compress -- --in pfad/zur/input.glb --out pfad/zur/output.glb --targetMB 1
```
- **Parameter**:
  - `--in`: Eingabe `.glb`
  - `--out`: Ausgabe `.glb`
  - `--targetMB` (optional): Zielgröße in MB (Standard: 1)

### API Endpoints
- `POST /api/compress`
  - Form-Data: `file` (einzelne `.glb`), `targetMB` (optional)
  - Response: komprimierte `.glb` (Content-Type: `model/gltf-binary`)
- `POST /api/compress-batch`
  - Form-Data: `files` (mehrere `.glb`), `targetMB` (optional)
  - Response: ZIP mit allen komprimierten `.glb` (Content-Type: `application/zip`)

### Wie es funktioniert (Pipeline)
Die Pipeline liegt in `src/compress.ts` und wird pro Iteration angewendet:
1. Vorbereiten: `dedup()`, `prune()`, `weld()`
2. Texturen: `textureCompress()` mit Sharp
   - WebP als Zielformat (optional AVIF), Resize auf `maxTex × maxTex`, Qualitätsreduktion
   - Zunächst Normalmaps ausgenommen, optional später mitkomprimiert
3. Quantisierung: `quantize()`
   - Dynamische Bits (z. B. stärkere Reduktion bei kleinen Texturen)
4. Geometrie: `draco()` (Encode Speed wird bei Bedarf reduziert → bessere Kompression)
5. Optional: Vereinfachung (meshoptimizer), falls aktiviert/verfügbar
6. Ausgabe schreiben und Größe prüfen; Parameter für nächsten Durchlauf eskalieren

Registrierte Extensions für I/O:
- `KHR_draco_mesh_compression`, `KHR_mesh_quantization`, `EXT_texture_webp`, `EXT_texture_avif`

### Konfiguration
In `src/compress.ts` im `defaultConfig`:
- **`maxIterations`**: maximale Durchläufe (Standard: 12)
- **`targetBytes`**: Zielgröße in Bytes (Standard: 1 MB)
- **`initialMaxTexture`**: Start-Max-Texturgröße (Standard: 1024)
- **`minMaxTexture`**: minimal erlaubte Max-Texturgröße (Standard: 128)
- **`qualityStart` / `qualityMin` / `qualityStep`**: Start/Minimum/Schrittweite der Texturqualität
- **`dracoEncodeSpeed`**: initiale Draco-Encode-Geschwindigkeit (kleiner = bessere Kompression)
- **`useSimplify`**: Geometrievereinfachung aktivieren (benötigt `meshoptimizer`)

Eskalationslogik (vereinfacht):
1. `maxTex` halbieren → 2. `quality` senken → 3. Normalmaps mitkomprimieren → 4. `dracoEncodeSpeed` reduzieren → 5. `useSimplify` aktivieren
6. Abbruch, wenn 3 Durchläufe keine messbare Verkleinerung (<1 KB) bringen.

### Grenzen & Qualität
- Starke Reduktion kann visuelle Qualität verringern (unscharfe Texturen, Artefakte, weniger Details).
- Sehr große/komplexe Modelle benötigen evtl. Vereinfachung (meshoptimizer) oder niedrigeres Ziel (<1 MB ggf. nicht erreichbar).

### Troubleshooting
- „Some Extensions were not registered…“: Gelöst, relevante Extensions werden für I/O registriert.
- Draco-Fehler (Decoder/Encoder): Wir registrieren sowohl `'draco3d.encoder'` als auch `'draco3d.decoder'` via `draco3dgltf`.
- „Unknown file extension .ts“: Wir bauen TypeScript und starten via `node dist/server.js` (siehe `npm run serve`).
- Größe sinkt nicht weiter: Die Schleife bricht mit Hinweis ab (beste erzielte Größe). Passen Sie `defaultConfig` oder aktivieren Sie Vereinfachung.

### Entwicklung
- **Skripte**:
  - `npm run build` – TypeScript-Build nach `dist/`
  - `npm run serve` – Build + Start Server (`dist/server.js`)
  - `npm run compress` – CLI-Kompression für einzelne Datei
- **Struktur**:
  - `src/compress.ts` – Kompressionslogik (Pipeline, Iteration, Eskalation)
  - `src/server.ts` – Express-API + statische UI
  - `public/` – Web-UI (HTML/JS)
  - `uploads/` / `outputs/` – temporäre Uploads/Ergebnisse

### Lizenz
ISC (Standard). Änderungen und Nutzung nach Bedarf.

