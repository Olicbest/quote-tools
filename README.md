# Quote to Video

A small browser tool that turns a typed quote into a vertical 9:16 short video with a slow
cinematic push-in. Everything is drawn on a canvas and recorded with MediaRecorder, so no
file ever leaves the device. There is no build step, no framework and no CDN.

Built as a portfolio piece by Dee Why.

## What it does

- Type or paste a quote. Line breaks become separate beats, up to ten lines.
- Pick one of six bundled backgrounds.
- Choose 8s, 11s or 15s, and light or dark text.
- Set the watermark handle (defaults to `@Dee Why`, top right).
- Watch the live preview, then press render to record a 1080x1920 `.webm` and download it.
- "Save a still (PNG)" grabs a single frame if you just want an image.

## Run it locally

No install needed, but it has to be served over HTTP. Opening `index.html` directly through
`file://` blocks the local font and script loads in most browsers.

    cd quote-to-video-tool
    python3 -m http.server 8080

Then open http://localhost:8080 in Chrome or Edge.

## Deploy to Vercel

It is a static folder, so any static host works.

Option A, drag and drop: go to vercel.com/new, choose the folder, deploy. No settings needed
since there is no build command and no framework.

Option B, with the CLI:

    npm i -g vercel
    cd quote-to-video-tool
    vercel --prod

Set the output directory to the project root if Vercel asks. No environment variables.

## Browser support, honestly

Rendering needs `MediaRecorder` with canvas capture:

- Chrome and Edge on desktop: works, this is what it was tested on.
- Chrome on Android: generally works.
- Firefox: `MediaRecorder` exists but the webm it produces from a canvas stream can be
  unreliable, so the download may fail or arrive empty.
- Safari and iOS Safari: canvas capture support is limited and older versions will not record
  at all. The live preview still runs there, and the PNG button still works.

The tool disables the render button and says so in the status line when the browser cannot do
it, rather than failing silently.

### One thing to expect in the recorded file

MediaRecorder output is a live stream, so the `.webm` carries no duration in its metadata
until something plays it back. TikTok, YouTube and VLC handle it fine. A strict desktop editor
may show the duration as unknown until it scans the file.

## How it is built

- `index.html` is the whole page: landing, tool, how it works, credits.
- `assets/css/styles.css` is the styling, including the page's own slow fade-up reveals.
- `assets/js/app.js` holds the canvas renderer, the animation timeline and the recording logic.
- `assets/img/` holds the six backgrounds at 1080x1920 plus small thumbnails.
- `assets/fonts/` holds two self-hosted variable fonts, Playfair Display for the quote and
  Inter for the interface. Both are open source (SIL Open Font License).

Animation values, if you want to change the feel: the background pushes in about 6 percent
across the whole clip, each line fades in over 1.35s with an ease-out, and all lines stay on
screen for the last third. The bottom 20 percent of the frame is kept clear because TikTok
puts its buttons and caption there.

## Photo credits

All six photos come from Wikimedia Commons. Four are CC0 and two are CC BY-SA 4.0. They are
cropped to 1080x1920, darkened and slightly desaturated for text legibility.

- Night Sky: "Stars and Milky Way at Holma Marina 1" by W.carter, CC0.
- Misty Pines: "Misty pines - Panorama" by Greg Zaal (via Poly Haven), CC0.
- Rain Glass: "Raindrops on a window with vibrant bokeh lights" by DP Singh Bhullar, CC BY-SA 4.0.
- City Lights: "Price Building illuminated at night in Quebec City" by Wilfredo Rodriguez, CC0.
- Dusk Water: "Sunset sky water", CC0.
- Quiet Dusk: "Fiery Sunset with Storm Clouds 02" by The open draft, CC BY-SA 4.0.

If you ship this publicly, search Wikimedia Commons for each exact title and add the file page
URL next to the credit, which is what CC BY-SA asks for. Nothing else in the project needs
attribution.

## Replacing the backgrounds

Drop a new image into `assets/img/` at 1080x1920 (or any portrait crop), add a small thumbnail
to `assets/img/thumbs/`, then add its entry to the `BACKGROUNDS` array at the top of
`assets/js/app.js`. Keep it dark enough for off-white text to read, or lean on the built-in
darkening overlay.

## v2 changes

- **Font style picker:** 8 bundled fonts (Playfair Display, Cormorant, Montserrat, Bebas Neue, Cinzel, Dancing Script, Caveat, Inter). Fonts load on demand, so the first visit stays light. Add more in `FONTS` in `assets/js/app.js` plus an `@font-face` in `styles.css`.
- **More slow-mo and animation:** text animation (Fade / Focus pull / Word by word), motion speed (Normal / Slow-mo / Dreamy), camera (Push in / Pull out / Drift), text position, floating light dust.
- **Backgrounds:** 6 photos plus 4 animated gradients (Aurora, Ember, Deep Ocean, Silk Mono).
- **Faster:** only the first background and font load before first paint, the rest load when idle; the live preview draws at half resolution (export is still 1080x1920); drawing pauses when the preview is off-screen; images are recompressed WebP; minified CSS/JS; the service worker now caches the app for instant repeat visits and offline use.
- **Extras:** Shuffle quote button, Share button on phones, settings remembered between visits, features and FAQ sections.

## Editing the code

Edit `assets/js/app.js` and `assets/css/styles.css`. The page loads these files directly.
If you need minified copies, rebuild them with:

    npx esbuild assets/js/app.js --minify --target=es2018 --outfile=assets/js/app.min.js
    npx esbuild assets/css/styles.css --minify --outfile=assets/css/styles.min.css

After changing assets, bump the version queries in `index.html` and `sw.js`, and the `V` cache version in `sw.js`.
