================================================================================
                        LIVING ASCII PORTRAIT
      Zero-Dependency, Self-Optimizing Real-Time ASCII Art Engine
================================================================================

Turn any portrait or photo into a living, breathing, interactive monochrome
ASCII artwork running at 60 FPS on HTML5 Canvas — with automatic photo
optimization, instant browser upload, and live hot-reloading.


--------------------------------------------------------------------------------
  KEY FEATURES
--------------------------------------------------------------------------------

  [1] AUTOMATIC OPTIMIZATION ON OPEN
      Open `index.html` over Live Server (or any HTTP server) and the built-in
      engine (`generate_portrait.js`) runs automatically in your browser:
        * Detects `source.png` (or `.jpg`, `.jpeg`, `.webp`).
        * Removes uniform/studio backgrounds with soft edge feathering.
        * Auto-tunes sharpening, face-aware gamma, and highlight glow levels.
        * Segments hair, face, eyes, forehead bindi, hands, and body.
        * Adapts grid density, camera framing, and close-up zoom per photo.

  [2] LIVE PHOTO WATCHER
      While `index.html` stays open, it continuously checks for updates to your
      source photo and hot-reloads the ASCII portrait automatically whenever
      the image changes on disk — no manual script or refresh needed.

  [3] INSTANT UPLOAD & DRAG-AND-DROP (Works Offline Too!)
      Click the minimal circular upload icon in the top-right corner (or drag
      and drop any image directly onto the page). An ASCII loading screen
      appears while your photo is decoded, optimized, and animated in real time
      — even when opened directly via `file://`.

  [4] LIVING ASCII HEART FALLBACK
      If no source image is present in the folder (or none is loaded), the
      canvas automatically renders a 3D-shaded, interactive Living ASCII Heart.

  [5] MULTI-LAYER LIVING ANIMATION (60 FPS, Zero GC)
      * Phase 1 (0–5s)    : Top-to-bottom digital dust materialization.
      * Phase 2 (7–10.4s) : Smooth cinematic zoom tailored to face size.
      * Flowing Hair      : Multi-zone harmonic breeze & drifting stray glyphs.
      * Living Eyes       : Smooth cursor gaze tracking & specular shimmer.
      * Subtle Breathing  : Independent micro-motion for face, hands, and body.
      * Interactive Wake  : Pointer repulsion + expanding click ripple waves.


--------------------------------------------------------------------------------
  QUICK START
--------------------------------------------------------------------------------

  OPTION A — Instant Upload (Zero Setup)
    1. Open `index.html` in any modern browser.
    2. Click the small upload icon at the top-right (or drag & drop a photo).
    3. Watch the loading screen optimize and materialize your ASCII portrait.

  OPTION B — VS Code Live Server (Auto-Sync with `source.png`)
    1. Place your photo in this folder named `source.png`
       (`.jpg`, `.jpeg`, or `.webp` are also supported).
    2. Open this folder in Visual Studio Code.
    3. Right-click `index.html` -> "Open with Live Server".
    4. Replace `source.png` anytime; the portrait updates automatically.

  OPTION C — Built-In Zero-Dependency Node Server + Watcher
    Run:
        node generate_portrait.js --serve
    Then open:
        http://localhost:3000/


--------------------------------------------------------------------------------
  CLI REFERENCE (OPTIONAL — FOR `file://` OR BATCH GENERATION)
--------------------------------------------------------------------------------

  When opening `index.html` via `file://`, browsers restrict `fetch()` access
  to local files, so `portrait-data.js` acts as the offline data source.

  Generate `portrait-data.js` once:
      node generate_portrait.js

  Auto-watch `source.png` and regenerate `portrait-data.js` on every change:
      node generate_portrait.js --watch

  Start local HTTP server + file watcher together:
      node generate_portrait.js --serve --port 3000

  Available options:
      -i, --input <path>        Input PNG image (default: source.png)
      -o, --output <path>       Output JS file (default: portrait-data.js)
      --cols <number>           ASCII grid columns (0 = auto)
      --rows <number>           ASCII grid rows (0 = auto)
      --keep-bg                 Keep uniform solid background intact
      --sharpen <number>        Override auto-sharpen amount
      --face-center <x,y>       Optional normalized face center (0..1)
      --left-eye <cx,cy,rx,ry>  Optional normalized left eye ellipse
      --right-eye <cx,cy,rx,ry> Optional normalized right eye ellipse
      -w, --watch               Watch input image and auto-regenerate
      -s, --serve               Start HTTP server + auto-watcher
      -p, --port <number>       Server port for --serve (default: 3000)
      -h, --help                Show CLI help


--------------------------------------------------------------------------------
  PROJECT FILES
--------------------------------------------------------------------------------

  index.html           Main entry point, canvas, upload icon & loading overlay
  styles.css           Pure black full-viewport layout & minimalist UI styles
  wallpaper.js         60 FPS ASCII simulation, camera, upload & live watcher
  generate_portrait.js Universal Browser + Node.js photo optimizer & generator
  portrait-data.js     Pre-generated portrait payload (used for file:// fallback)
  README.txt           Documentation & quick-start guide


--------------------------------------------------------------------------------
  NOTES
--------------------------------------------------------------------------------

  * Requires zero npm packages or external libraries.
  * Keep all project files together in the same folder without renaming them.
  * For best results, use a clear front/three-quarter portrait photo.

================================================================================
