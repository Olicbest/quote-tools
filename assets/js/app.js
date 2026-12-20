/* =============================================================================
   Quote to Video
   -----------------------------------------------------------------------------
   A quote is drawn onto a 1080 x 1920 canvas (a slow background push-in, text
   fading in line by line) and that canvas is recorded with MediaRecorder.

   How the pieces fit:
     1. IMAGES      six local photos, preloaded and decoded before first paint
     2. TEXT CACHE  each line is rendered once onto its own small canvas with the
                    halo baked in; the animation only changes globalAlpha, so a
                    frame costs a few drawImage calls instead of a shadow blur
     3. TIMELINE    one pure function drawFrame(t, duration) that both the live
                    preview and the recorder use, so what you see is what is
                    exported
     4. RECORDER    canvas.captureStream(30) -> MediaRecorder -> Blob -> download

   No dependencies. No network calls. Everything below is plain ES2019.
   ========================================================================== */

(function () {
  'use strict';

  /* ---------------------------------------------------------------------------
     Constants
     ------------------------------------------------------------------------ */

  var CANVAS_W = 1080;
  var CANVAS_H = 1920;
  var MAX_LINES = 10;

  // Generous safe margins. The bottom 20% (384px) is deliberately left empty:
  // that is where TikTok draws its buttons and caption.
  var MARGIN_X = 100;                 // 100px each side -> 880px of text width
  var MAX_TEXT_W = CANVAS_W - MARGIN_X * 2;
  var SAFE_TOP = 200;
  var SAFE_BOTTOM = CANVAS_H * 0.8;   // 1536px

  // Animation
  var FADE_DURATION = 1.35;   // seconds, each line (spec: 1.2 - 1.5)
  var FADE_START = 0.85;      // first line starts just after the clip opens
  var PUSH_IN = 0.065;        // 6.5% background push-in across the whole clip
  var PREVIEW_HOLD = 1.2;     // hold the last frame before the preview loops
  var PREVIEW_DIP = 0.45;     // soft fade-to-black between preview loops

  var INK = {
    light: { text: '#F6F3EB', halo: 'rgba(0, 0, 0, 0.62)', halo2: 'rgba(0, 0, 0, 0.34)' },
    dark:  { text: '#14161C', halo: 'rgba(255, 255, 255, 0.72)', halo2: 'rgba(255, 255, 255, 0.45)' }
  };

  var FONTS = [
    { id: 'playfair',  name: 'Playfair Display', fam: '"Playfair Display"',  wt: 600, fb: 'Georgia, serif',          up: 0, ls: 0, sc: 1,    file: null },
    { id: 'cormorant', name: 'Cormorant',        fam: '"Cormorant Garamond"', wt: 600, fb: 'Georgia, serif',          up: 0, ls: 0, sc: 1.12, file: 'CormorantGaramond-600.woff2' },
    { id: 'montserrat',name: 'Montserrat',       fam: '"Montserrat"',         wt: 600, fb: 'system-ui, sans-serif',   up: 0, ls: 0, sc: 0.88, file: 'Montserrat-var.woff2' },
    { id: 'bebas',     name: 'Bebas Neue',       fam: '"Bebas Neue"',         wt: 400, fb: 'Impact, sans-serif',      up: 1, ls: 3, sc: 1.22, file: 'BebasNeue-400.woff2' },
    { id: 'cinzel',    name: 'Cinzel',           fam: '"Cinzel"',             wt: 600, fb: 'Georgia, serif',          up: 1, ls: 2, sc: 0.84, file: 'Cinzel-var.woff2' },
    { id: 'dancing',   name: 'Dancing Script',   fam: '"Dancing Script"',     wt: 600, fb: 'cursive',                 up: 0, ls: 0, sc: 1.18, file: 'DancingScript-var.woff2' },
    { id: 'caveat',    name: 'Caveat',           fam: '"Caveat"',             wt: 600, fb: 'cursive',                 up: 0, ls: 0, sc: 1.3,  file: 'Caveat-var.woff2' },
    { id: 'inter',     name: 'Inter',            fam: '"Inter"',              wt: 600, fb: 'system-ui, sans-serif',   up: 0, ls: 0, sc: 0.9,  file: null }
  ];
  function curFont() { return FONTS[state.fontIndex] || FONTS[0]; }
  function quoteFont(size) { var f = curFont(); return f.wt + ' ' + size + 'px ' + f.fam + ', ' + f.fb; }
  function fmt(text) { return curFont().up ? String(text).toUpperCase() : text; }
  function setLS(g, size) { try { g.letterSpacing = (curFont().ls * size / 48) + 'px'; } catch (e) { /* older engines */ } }
  function hexA(hex, a) {
    var n = parseInt(hex.slice(1), 16);
    return 'rgba(' + (n >> 16 & 255) + ',' + (n >> 8 & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  var QUOTES = [
    'Some days ask more of you\nthan you think you have.\nGive them the quiet version of brave.',
    'You are not behind.\nYou are building something\nthat takes time.',
    'Be gentle with yourself.\nYou are doing the best\nyou can with what you have.',
    'Small steps still move you forward.\nKeep going.',
    'The version of you\nyou are working toward\nis already proud of you.',
    'Stay patient.\nGreat things are growing\nin the quiet.',
    'Your pace is your own.\nDo not rush the bloom.',
    'Do it scared.\nDo it tired.\nDo it anyway.',
    'Peace is a decision\nyou make again\nevery morning.',
    'Believe in the person\nyou are becoming.',
    'You have survived every hard day so far.\nToday is no different.',
    'Choose the path\nthat lets you sleep\nin peace.',
    'What is meant for you\nwill find you\nwhen you are ready.',
    'Let today be proof\nthat you can start again.',
    'Courage is quiet.\nIt keeps showing up.',
    'Your future self\nis watching.\nMake them proud.'
  ];

  var DUST = [];
  (function () { var sd = 7; function r() { sd = (sd * 16807) % 2147483647; return sd / 2147483647; }
    for (var i = 0; i < 34; i++) DUST.push({ x: r(), y: r(), sz: 18 + r() * 56, sp: 0.012 + r() * 0.03, sw: 20 + r() * 50, ph: r() * 6.28, al: 0.12 + r() * 0.3 }); })();
  var UI_FONT = '"Inter", system-ui, -apple-system, "Segoe UI", sans-serif';

  var BACKGROUNDS = [
    { id: 'bg-1', name: 'Night Sky',   src: 'assets/img/bg-1.webp', thumb: 'assets/img/thumbs/bg-1.webp' },
    { id: 'bg-2', name: 'Misty Pines', src: 'assets/img/bg-2.webp', thumb: 'assets/img/thumbs/bg-2.webp' },
    { id: 'bg-3', name: 'Rain Glass',  src: 'assets/img/bg-3.webp', thumb: 'assets/img/thumbs/bg-3.webp' },
    { id: 'bg-4', name: 'City Lights', src: 'assets/img/bg-4.webp', thumb: 'assets/img/thumbs/bg-4.webp' },
    { id: 'bg-5', name: 'Dusk Water',  src: 'assets/img/bg-5.webp', thumb: 'assets/img/thumbs/bg-5.webp' },
    { id: 'bg-6', name: 'Quiet Dusk',  src: 'assets/img/bg-6.webp', thumb: 'assets/img/thumbs/bg-6.webp' },
    { id: 'g-aurora', name: 'Aurora',     type: 'gradient', colors: ['#0b1026', '#1f6f8b', '#7a3fa0', '#2ec4b6'], css: 'linear-gradient(135deg,#0b1026,#1f6f8b 55%,#7a3fa0)' },
    { id: 'g-ember',  name: 'Ember',      type: 'gradient', colors: ['#12060a', '#a3262f', '#f08a3c', '#ffd27a'], css: 'linear-gradient(135deg,#12060a,#a3262f 55%,#f08a3c)' },
    { id: 'g-ocean',  name: 'Deep Ocean', type: 'gradient', colors: ['#02121f', '#0a4a6e', '#1b87a8', '#6fd3e0'], css: 'linear-gradient(135deg,#02121f,#0a4a6e 55%,#1b87a8)' },
    { id: 'g-mono',   name: 'Silk Mono',  type: 'gradient', colors: ['#0b0c10', '#2a2d36', '#555a68', '#9aa0b0'], css: 'linear-gradient(135deg,#0b0c10,#2a2d36 55%,#555a68)' }
  ];

  /* ---------------------------------------------------------------------------
     State
     ------------------------------------------------------------------------ */

  var state = {
    quote: '',
    bgIndex: 0,
    bg: null,
    fontIndex: 0,
    anim: 'fade',
    speed: 1,
    camera: 'push',
    posY: 0.44,
    dust: true,
    visible: true,
    dustSprite: null,
    images: [],          // HTMLImageElement[] (loaded lazily)
    image: null,         // the selected image, decoded
    duration: 8,
    ink: 'light',
    handle: '@Dee Why',
    cache: null,         // text layout cache
    scrim: null,         // cached overlay canvas
    mode: 'idle',        // 'idle' | 'preview' | 'render'
    ready: false,
    rendering: false,
    recorder: null,
    chunks: [],
    resultUrl: null,
    stillUrl: null,
    rafId: 0
  };

  /* ---------------------------------------------------------------------------
     DOM
     ------------------------------------------------------------------------ */

  var canvas = document.getElementById('stage-canvas');
  var ctx = canvas.getContext('2d');

  var el = {
    quote: document.getElementById('quote'),
    lineCounter: document.getElementById('line-counter'),
    thumbs: document.getElementById('thumbs'),
    bgName: document.getElementById('bg-name'),
    length: document.getElementById('length'),
    ink: document.getElementById('ink'),
    handle: document.getElementById('handle'),
    render: document.getElementById('render'),
    renderLabel: document.getElementById('render-label'),
    still: document.getElementById('still'),
    stillDownload: document.getElementById('still-download'),
    statusText: document.getElementById('status-text'),
    progressWrap: document.getElementById('progress-wrap'),
    progressFill: document.getElementById('progress-fill'),
    progressText: document.getElementById('progress-text'),
    result: document.getElementById('result'),
    resultVideo: document.getElementById('result-video'),
    resultTitle: document.getElementById('result-title'),
    resultNote: document.getElementById('result-note'),
    download: document.getElementById('download'),
    stageCaption: document.getElementById('stage-caption'),
    fonts: document.getElementById('fonts'),
    fontName: document.getElementById('font-name'),
    anim: document.getElementById('anim'),
    speed: document.getElementById('speed'),
    camera: document.getElementById('camera'),
    pos: document.getElementById('pos'),
    dust: document.getElementById('dust'),
    shuffle: document.getElementById('shuffle'),
    share: document.getElementById('share')
  };

  /* ---------------------------------------------------------------------------
     Small helpers
     ------------------------------------------------------------------------ */

  function clamp(v, min, max) { return Math.min(max, Math.max(min, v)); }

  // easeOutSine: fastest at the start, drifting to a stop. Used for the push-in.
  function easeOutSine(p) { return Math.sin((p * Math.PI) / 2); }

  // easeOutCubic: the soft landing for each line of text.
  function easeOutCubic(p) { return 1 - Math.pow(1 - p, 3); }

  function setStatus(text, kind) {
    el.statusText.textContent = text;
    el.statusText.className = 'status-text' + (kind ? ' is-' + kind : '');
  }

  /* ---------------------------------------------------------------------------
     Measuring canvas
     ------------------------------------------------------------------------ */

  var measureCanvas = document.createElement('canvas');
  var measureCtx = measureCanvas.getContext('2d');

  function measureText(text, size) {
    measureCtx.font = quoteFont(size);
    setLS(measureCtx, size);
    return measureCtx.measureText(fmt(text)).width;
  }

  /* ---------------------------------------------------------------------------
     Splitting the quote into up to ten lines
     ------------------------------------------------------------------------ */

  /**
   * Balance a list of words over n lines, aiming for similar line lengths.
   * Greedy but weighted by character count, which looks tidier than even word
   * counts on short lines.
   */
  function balancedWrap(words, n) {
    var total = words.reduce(function (sum, w) { return sum + w.length; }, 0);
    var target = total / n;
    var lines = [];
    var current = [];
    var currentLen = 0;

    for (var i = 0; i < words.length; i++) {
      var word = words[i];
      var add = current.length ? word.length + 1 : word.length;
      var isLastAllowed = lines.length >= n - 1;
      if (current.length && !isLastAllowed && currentLen + add > target * 1.12) {
        lines.push(current.join(' '));
        current = [word];
        currentLen = word.length;
      } else {
        current.push(word);
        currentLen += add;
      }
    }
    if (current.length) lines.push(current.join(' '));
    return lines;
  }

  /**
   * Turn whatever is in the textarea into up to MAX_LINES lines.
   * Hand-typed line breaks win. A single paragraph is balanced automatically.
   */
  function splitQuote(raw) {
    var cleaned = (raw || '').replace(/\r/g, '').trim();
    if (!cleaned) return ['Your words here'];

    var typed = cleaned.split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
    if (typed.length >= 2) return typed.slice(0, MAX_LINES);

    var words = typed[0].split(/\s+/);
    if (words.length < 4) return [typed[0]];

    for (var n = 1; n <= MAX_LINES; n++) {
      var lines = balancedWrap(words, n);
      var widest = lines.reduce(function (max, line) {
        return Math.max(max, measureText(line, 96 * curFont().sc));
      }, 0);
      if (widest <= MAX_TEXT_W || n === MAX_LINES) return lines;
    }
    return [typed[0]];
  }

  /**
   * Largest font size (up to 96px) at which every line fits the safe width and
   * the whole block still leaves the bottom fifth of the frame empty.
   */
  function fitFontSize(lines) {
    var size = Math.round(96 * curFont().sc / 4) * 4;
    var min = 36;
    while (size > min) {
      var lineHeight = size * 1.33;
      var blockH = lineHeight * lines.length;
      var widest = lines.reduce(function (max, line) {
        return Math.max(max, measureText(line, size));
      }, 0);
      if (widest <= MAX_TEXT_W && blockH <= SAFE_BOTTOM - SAFE_TOP - 120) break;
      size -= 4;
    }
    var widestAtSize = lines.reduce(function (max, line) {
      return Math.max(max, measureText(line, size));
    }, 0);
    if (widestAtSize > MAX_TEXT_W) size *= MAX_TEXT_W / widestAtSize;
    return size;
  }

  /* ---------------------------------------------------------------------------
     Text cache: every line is rasterised once, halo included
     ------------------------------------------------------------------------ */

  function layerFor(text, size, font, ink, pad, w, h, align, x) {
    var layer = document.createElement('canvas');
    layer.width = w;
    layer.height = h;
    var lc = layer.getContext('2d');
    lc.font = font;
    setLS(lc, size);
    lc.textAlign = align;
    lc.textBaseline = 'middle';
    lc.fillStyle = ink.text;
    // Two passes: a wide soft halo, then a tighter one, for contrast on any photo.
    lc.shadowColor = ink.halo;
    lc.shadowBlur = 38;
    lc.shadowOffsetX = 0;
    lc.shadowOffsetY = 6;
    lc.fillText(text, x, h / 2);
    lc.shadowColor = ink.halo2;
    lc.shadowBlur = 16;
    lc.fillText(text, x, h / 2);
    return layer;
  }

  // progressively blurred copies (down-scale then up-scale) for the focus-pull animation
  function makeBlurs(layer, w, h) {
    var out = [layer];
    [0.5, 0.28, 0.16, 0.09].forEach(function (k) {
      var small = document.createElement('canvas');
      small.width = Math.max(8, Math.round(w * k));
      small.height = Math.max(8, Math.round(h * k));
      small.getContext('2d').drawImage(layer, 0, 0, small.width, small.height);
      var big = document.createElement('canvas');
      big.width = w; big.height = h;
      var g = big.getContext('2d');
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(small, 0, 0, w, h);
      out.push(big);
    });
    return out;
  }

  function buildTextCache() {
    var lines = splitQuote(state.quote);
    var size = fitFontSize(lines);
    var lineHeight = size * 1.33;
    var ink = INK[state.ink];
    var font = quoteFont(size);
    var pad = 64; // room for the shadow blur
    var blockHeight = lineHeight * lines.length;
    var blockTop = clamp(state.posY * CANVAS_H - blockHeight / 2, SAFE_TOP, SAFE_BOTTOM - blockHeight);

    var cache = { lines: [], size: size, lineHeight: lineHeight, count: lines.length };

    lines.forEach(function (raw, i) {
      var text = fmt(raw);
      var textW = measureText(raw, size);
      var w = Math.ceil(textW) + pad * 2;
      var h = Math.ceil(lineHeight) + pad * 2;
      var layer = layerFor(text, size, font, ink, pad, w, h, 'center', w / 2);
      var line = {
        canvas: layer, w: w, h: h,
        x: Math.round(CANVAS_W / 2 - w / 2),
        y: Math.round(blockTop + i * lineHeight + lineHeight / 2 - h / 2),
        blurs: null, words: null
      };

      if (state.anim === 'blur') line.blurs = makeBlurs(layer, w, h);

      if (state.anim === 'word') {
        var words = text.split(' ');
        var startX = CANVAS_W / 2 - textW / 2;
        measureCtx.font = font;
        setLS(measureCtx, size);
        line.words = words.map(function (word, j) {
          var prefix = words.slice(0, j).join(' ') + (j ? ' ' : '');
          var px = j ? measureCtx.measureText(prefix).width : 0;
          var ww = Math.ceil(measureCtx.measureText(word).width) + pad * 2;
          return {
            canvas: layerFor(word, size, font, ink, pad, ww, h, 'left', pad),
            w: ww, h: h,
            x: Math.round(startX + px - pad),
            y: line.y
          };
        });
      }
      cache.lines.push(line);
    });

    state.cache = cache;
  }

  /* ---------------------------------------------------------------------------
     Scrim: the dark (or light) veil that guarantees contrast
     ------------------------------------------------------------------------ */

  function buildScrim() {
    var c = document.createElement('canvas');
    c.width = CANVAS_W;
    c.height = CANVAS_H;
    var g = c.getContext('2d');

    if (state.ink === 'light') {
      // darken everything a touch, then weight the top and bottom edges
      g.fillStyle = 'rgba(7, 8, 11, 0.30)';
      g.fillRect(0, 0, CANVAS_W, CANVAS_H);

      var top = g.createLinearGradient(0, 0, 0, CANVAS_H * 0.34);
      top.addColorStop(0, 'rgba(7, 8, 11, 0.88)');
      top.addColorStop(1, 'rgba(7, 8, 11, 0)');
      g.fillStyle = top;
      g.fillRect(0, 0, CANVAS_W, CANVAS_H * 0.34);

      var bottom = g.createLinearGradient(0, CANVAS_H * 0.56, 0, CANVAS_H);
      bottom.addColorStop(0, 'rgba(7, 8, 11, 0)');
      bottom.addColorStop(0.55, 'rgba(7, 8, 11, 0.62)');
      bottom.addColorStop(1, 'rgba(7, 8, 11, 0.96)');
      g.fillStyle = bottom;
      g.fillRect(0, CANVAS_H * 0.56, CANVAS_W, CANVAS_H * 0.44);
    } else {
      // dark ink needs a light veil instead, or it disappears into a night shot
      g.fillStyle = 'rgba(244, 242, 236, 0.58)';
      g.fillRect(0, 0, CANVAS_W, CANVAS_H);

      var top2 = g.createLinearGradient(0, 0, 0, CANVAS_H * 0.4);
      top2.addColorStop(0, 'rgba(244, 242, 236, 0.86)');
      top2.addColorStop(1, 'rgba(244, 242, 236, 0)');
      g.fillStyle = top2;
      g.fillRect(0, 0, CANVAS_W, CANVAS_H * 0.4);

      var bottom2 = g.createLinearGradient(0, CANVAS_H * 0.6, 0, CANVAS_H);
      bottom2.addColorStop(0, 'rgba(244, 242, 236, 0.2)');
      bottom2.addColorStop(1, 'rgba(244, 242, 236, 0.9)');
      g.fillStyle = bottom2;
      g.fillRect(0, CANVAS_H * 0.6, CANVAS_W, CANVAS_H * 0.4);
    }

    // gentle vignette, keeps the eye on the words
    var vignette = g.createRadialGradient(
      CANVAS_W / 2, CANVAS_H * 0.45, CANVAS_H * 0.25,
      CANVAS_W / 2, CANVAS_H * 0.45, CANVAS_H * 0.8
    );
    vignette.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vignette.addColorStop(1, state.ink === 'light' ? 'rgba(0, 0, 0, 0.34)' : 'rgba(0, 0, 0, 0.10)');
    g.fillStyle = vignette;
    g.fillRect(0, 0, CANVAS_W, CANVAS_H);

    state.scrim = c;
  }

  /* ---------------------------------------------------------------------------
     Drawing
     ------------------------------------------------------------------------ */

  function drawGradient(t) {
    var c = state.bg.colors;
    var W = CANVAS_W, H = CANVAS_H;
    ctx.fillStyle = c[0];
    ctx.fillRect(0, 0, W, H);
    var blobs = [[0.2, 0.25, c[1], 0.95], [0.8, 0.45, c[2], 0.85], [0.35, 0.82, c[3], 0.7], [0.78, 0.12, c[1], 0.65]];
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    for (var i = 0; i < blobs.length; i++) {
      var b = blobs[i];
      var cx = W * (b[0] + 0.14 * Math.sin(t * 0.22 + i * 1.7));
      var cy = H * (b[1] + 0.08 * Math.cos(t * 0.18 + i * 2.3));
      var r = H * (0.55 + 0.06 * Math.sin(t * 0.3 + i));
      var g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, hexA(b[2], b[3] * 0.85));
      g.addColorStop(1, hexA(b[2], 0));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.restore();
  }

  function drawBackground(progress, t) {
    if (state.bg && state.bg.type === 'gradient') { drawGradient(t); return; }
    var img = state.image;
    if (!img) {
      ctx.fillStyle = '#0a0b0f';
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      return;
    }

    var p = clamp(progress, 0, 1);
    var zoom = 1;
    var pan = 0;
    if (state.camera === 'pull') {
      zoom = 1 + PUSH_IN * (1 - easeOutSine(p));          // starts close, slowly widens
    } else if (state.camera === 'drift') {
      zoom = 1 + 0.05;                                      // steady, with a slow sideways glide
      pan = (p - 0.5) * 0.04 * CANVAS_W;
    } else {
      zoom = 1 + PUSH_IN * easeOutSine(p);                  // slow push-in, easing to a stop
    }
    var scale = Math.max(CANVAS_W / img.width, CANVAS_H / img.height) * zoom;
    var dw = img.width * scale;
    var dh = img.height * scale;
    ctx.drawImage(img, (CANVAS_W - dw) / 2 + pan, (CANVAS_H - dh) / 2, dw, dh);
  }

  function buildDustSprite() {
    var c = document.createElement('canvas');
    c.width = c.height = 64;
    var g = c.getContext('2d');
    var col = state.ink === 'light' ? '255,244,224' : '70,56,40';
    var rg = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    rg.addColorStop(0, 'rgba(' + col + ',0.95)');
    rg.addColorStop(0.35, 'rgba(' + col + ',0.35)');
    rg.addColorStop(1, 'rgba(' + col + ',0)');
    g.fillStyle = rg;
    g.fillRect(0, 0, 64, 64);
    state.dustSprite = c;
  }

  // slow rising bokeh specks, fully deterministic so preview and export match
  function drawDust(t) {
    if (!state.dust || !state.dustSprite) return;
    ctx.save();
    for (var i = 0; i < DUST.length; i++) {
      var d = DUST[i];
      var y = (((d.y - t * d.sp) % 1) + 1) % 1;
      var yy = y * (CANVAS_H + 200) - 100;
      var xx = d.x * CANVAS_W + Math.sin(t * 0.35 + d.ph) * d.sw;
      var tw = 0.6 + 0.4 * Math.sin(t * 0.9 + d.ph * 3);
      var edge = Math.min(1, y * 6, (1 - y) * 6);
      ctx.globalAlpha = d.al * tw * edge;
      ctx.drawImage(state.dustSprite, xx - d.sz / 2, yy - d.sz / 2, d.sz, d.sz);
    }
    ctx.restore();
  }

  function drawLines(t, duration) {
    var c = state.cache;
    if (!c) return;
    var n = c.lines.length;
    var sp = state.speed;

    // Slow-mo stretches every fade, stagger and word gap. If that would run past
    // ~86% of the clip, everything is compressed together so the text always lands.
    var fade = FADE_DURATION / sp;
    var stag = (1.0 + (duration - 8) * 0.16) / sp;
    var wGap = 0.24 / sp;
    var wFade = 0.95 / sp;
    var wordMode = state.anim === 'word';
    var end = c.lines.reduce(function (max, line, i) {
      return Math.max(max, i * stag + (wordMode && line.words ? (line.words.length - 1) * wGap + wFade : fade));
    }, 0);
    var need = FADE_START + end;
    var k = Math.min(1, (duration * 0.86 - FADE_START) / (need - FADE_START));
    fade *= k; stag *= k; wGap *= k; wFade *= k;

    for (var i = 0; i < n; i++) {
      var line = c.lines[i];
      var start = FADE_START + i * stag;

      if (wordMode && line.words) {
        for (var j = 0; j < line.words.length; j++) {
          var wp = clamp((t - (start + j * wGap)) / wFade, 0, 1);
          if (wp <= 0) continue;
          var we = easeOutCubic(wp);
          var w = line.words[j];
          ctx.globalAlpha = we;
          ctx.drawImage(w.canvas, w.x, w.y + (1 - we) * 18, w.w, w.h);
        }
        continue;
      }

      var p = clamp((t - start) / fade, 0, 1);
      if (p <= 0) continue;
      var eased = easeOutCubic(p);
      ctx.globalAlpha = eased;

      if (state.anim === 'blur' && line.blurs) {
        var lvl = Math.min(line.blurs.length - 1, Math.floor((1 - eased) * line.blurs.length));
        ctx.drawImage(line.blurs[lvl], line.x, line.y + (1 - eased) * 10, line.w, line.h);
      } else {
        ctx.drawImage(line.canvas, line.x, line.y + (1 - eased) * 24, line.w, line.h);
      }
    }
    ctx.globalAlpha = 1;
  }

  function drawWatermark() {
    var handle = (state.handle || '').trim();
    if (!handle) return;

    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.font = '500 30px ' + UI_FONT;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = state.ink === 'light' ? '#F6F3EB' : '#14161C';
    // letterSpacing is supported in current Chrome/Edge/Safari; harmless if not
    try { ctx.letterSpacing = '3px'; } catch (e) { /* older engines */ }
    ctx.fillText(handle, CANVAS_W - 64, 112);
    try { ctx.letterSpacing = '0px'; } catch (e) { /* ignore */ }
    ctx.restore();
  }

  /**
   * One frame. t is seconds from the start, duration is the clip length.
   * The preview and the recorder both call exactly this.
   */
  function drawFrame(t, duration) {
    var progress = clamp(t / duration, 0, 1);
    var r = canvas.width / CANVAS_W; // 0.5 while previewing, 1 while exporting

    ctx.setTransform(r, 0, 0, r, 0, 0);
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
    drawBackground(progress, t);
    if (state.scrim) ctx.drawImage(state.scrim, 0, 0);
    drawDust(t);
    drawLines(t, duration);
    drawWatermark();
  }

  /* ---------------------------------------------------------------------------
     Animation loop (preview mode and render mode)
     ------------------------------------------------------------------------ */

  function startLoop() {
    cancelAnimationFrame(state.rafId);
    state.t0 = performance.now();
    state.rafId = requestAnimationFrame(tick);
  }

  function tick(now) {
    var duration = state.duration;

    if (state.mode === 'preview') {
      if (!state.visible || document.hidden) { state.rafId = requestAnimationFrame(tick); return; }
      var elapsed = (now - state.t0) / 1000;
      var cycle = duration + PREVIEW_HOLD + PREVIEW_DIP;
      var ct = elapsed % cycle;

      if (ct < duration) {
        drawFrame(ct, duration);
      } else if (ct < duration + PREVIEW_HOLD) {
        drawFrame(duration, duration);
      } else {
        // soft dip to black, then the preview starts again
        drawFrame(duration, duration);
        var dip = (ct - duration - PREVIEW_HOLD) / PREVIEW_DIP;
        ctx.fillStyle = 'rgba(4, 5, 7, ' + clamp(dip, 0, 1).toFixed(3) + ')';
        ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      }
      state.rafId = requestAnimationFrame(tick);
      return;
    }

    if (state.mode === 'render') {
      var rt = (now - state.t0) / 1000;
      var t = Math.min(rt, duration);
      drawFrame(t, duration);
      updateProgress(t / duration);

      if (rt >= duration + 0.06) {
        stopRecording();
        return;
      }
      state.rafId = requestAnimationFrame(tick);
      return;
    }
  }

  // The live preview is drawn at half resolution (4x cheaper); export is full 1080x1920.
  function setRes(full) {
    var w = full ? CANVAS_W : CANVAS_W / 2;
    var h = full ? CANVAS_H : CANVAS_H / 2;
    if (canvas.width !== w) { canvas.width = w; canvas.height = h; }
  }

  /* ---------------------------------------------------------------------------
     MediaRecorder
     ------------------------------------------------------------------------ */

  function pickMimeType() {
    if (!window.MediaRecorder) return '';
    var candidates = [
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
      'video/mp4'
    ];
    for (var i = 0; i < candidates.length; i++) {
      try {
        if (MediaRecorder.isTypeSupported(candidates[i])) return candidates[i];
      } catch (e) { /* keep trying */ }
    }
    return '';
  }

  function canRecord() {
    return !!(window.MediaRecorder && canvas.captureStream && MediaRecorder.prototype.start);
  }

  function updateProgress(p) {
    var pct = Math.round(clamp(p, 0, 1) * 100);
    el.progressFill.style.width = pct + '%';
    el.progressText.textContent = pct + '%';
  }

  function startRecording() {
    if (state.rendering || !state.ready) return;

    if (!canRecord()) {
      setStatus(
        'This browser cannot capture a canvas with MediaRecorder. Chrome, Edge or a recent Firefox can. You can still save a single frame as a PNG below.',
        'error'
      );
      el.still.disabled = false;
      return;
    }

    state.rendering = true;
    setRes(true);
    state.chunks = [];
    el.result.hidden = true;
    el.progressWrap.hidden = false;
    updateProgress(0);
    document.body.classList.add('is-recording');
    el.render.disabled = true;
    el.still.disabled = true;
    el.renderLabel.textContent = 'Recording…';
    setStatus('Recording ' + state.duration + 's at 30fps. Keep this tab visible until it finishes.');

    var stream;
    try {
      drawFrame(0, state.duration);
      stream = canvas.captureStream(30);
    } catch (e) {
      failRecording('Could not start capture: ' + e.message);
      return;
    }

    var mime = pickMimeType();
    var options = { videoBitsPerSecond: 8000000 };
    if (mime) options.mimeType = mime;

    var recorder;
    try {
      recorder = new MediaRecorder(stream, options);
    } catch (e) {
      // very old engines reject the mimeType / options object
      try {
        recorder = new MediaRecorder(stream);
      } catch (e2) {
        stream.getTracks().forEach(function (track) { track.stop(); });
        failRecording('MediaRecorder refused to start: ' + e2.message);
        return;
      }
    }

    state.recorder = recorder;
    state.stream = stream;

    recorder.ondataavailable = function (event) {
      if (event.data && event.data.size > 0) state.chunks.push(event.data);
    };

    recorder.onerror = function (event) {
      failRecording('Recording failed: ' + (event.error ? event.error.name : 'unknown error'));
    };

    recorder.onstop = function () {
      finalizeRecording(stream);
    };

    // stop the preview loop and drive the canvas from the recording clock
    state.mode = 'render';
    state.t0 = performance.now();
    cancelAnimationFrame(state.rafId);
    state.rafId = requestAnimationFrame(tick);

    try {
      recorder.start(250); // collect a chunk every 250ms
    } catch (e) {
      failRecording('MediaRecorder failed to start: ' + e.message);
    }
  }

  function stopRecording() {
    state.mode = 'idle';
    cancelAnimationFrame(state.rafId);
    updateProgress(1);
    try {
      if (state.recorder && state.recorder.state !== 'inactive') state.recorder.stop();
    } catch (e) {
      failRecording('Could not stop the recorder: ' + e.message);
    }
  }

  function finalizeRecording(stream) {
    document.body.classList.remove('is-recording');
    state.rendering = false;
    el.progressWrap.hidden = true;
    setRes(false);
    el.render.disabled = false;
    el.still.disabled = false;
    el.renderLabel.textContent = 'Render video';

    if (stream && stream.getTracks) {
      stream.getTracks().forEach(function (track) { track.stop(); });
    }

    var type = (state.chunks[0] && state.chunks[0].type) || 'video/webm';
    var blob = new Blob(state.chunks, { type: type });

    if (!blob.size) {
      setStatus(
        'The recorder produced an empty file. That usually means the canvas was not painting (for example the tab was in the background). Try again with this tab visible.',
        'error'
      );
      resumePreview();
      return;
    }

    if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
    state.resultUrl = URL.createObjectURL(blob);

    var mb = (blob.size / (1024 * 1024)).toFixed(2);
    var ext = type.indexOf('mp4') !== -1 ? 'mp4' : 'webm';
    var filename = 'quote-video-' + state.duration + 's.' + ext;

    el.result.hidden = false;
    el.resultVideo.src = state.resultUrl;
    el.resultTitle.textContent = 'Your video · ' + mb + ' MB · ' + state.duration + 's';
    el.download.href = state.resultUrl;
    el.download.download = filename;
    el.download.textContent = 'Download .' + ext;
    el.resultNote.textContent = ext.toUpperCase() + ' · 1080 × 1920 · no audio track.';

    setStatus('Done. Check the preview above, then download.', 'good');
    prepareShare(blob, filename);
    resumePreview();
  }

  function failRecording(message) {
    document.body.classList.remove('is-recording');
    state.rendering = false;
    if (state.stream) state.stream.getTracks().forEach(function (track) { track.stop(); });
    setRes(false);
    state.mode = 'idle';
    cancelAnimationFrame(state.rafId);
    el.progressWrap.hidden = true;
    el.render.disabled = false;
    el.still.disabled = false;
    el.renderLabel.textContent = 'Render video';
    setStatus(message, 'error');
    resumePreview();
  }

  function resumePreview() {
    if (!state.ready) return;
    state.mode = 'preview';
    startLoop();
  }

  /* ---------------------------------------------------------------------------
     Still frame fallback
     ------------------------------------------------------------------------ */

  function saveStill() {
    if (state.rendering || !state.ready) return;
    // draw the fully revealed frame at full size, so the PNG never catches a half-faded line
    var wasMode = state.mode;
    cancelAnimationFrame(state.rafId);
    setRes(true);
    drawFrame(state.duration, state.duration);

    el.render.disabled = true;
    el.still.disabled = true;
    canvas.toBlob(function (blob) {
      setRes(false);
      el.render.disabled = false;
      el.still.disabled = false;
      if (!blob) {
        setStatus('Could not export a still from this canvas.', 'error');
        if (wasMode === 'preview') resumePreview();
        return;
      }
      if (state.stillUrl) URL.revokeObjectURL(state.stillUrl);
      state.stillUrl = URL.createObjectURL(blob);
      el.stillDownload.href = state.stillUrl;
      el.stillDownload.download = 'quote-still-' + state.duration + 's.png';
      el.stillDownload.hidden = false;
      el.stillDownload.click();
      setStatus('PNG ready. Use Download PNG if the download did not start.', 'good');
      if (wasMode === 'preview') resumePreview();
    }, 'image/png');
  }

  function prepareShare(blob, filename) {
    if (!el.share) return;
    try {
      var file = new File([blob], filename, { type: blob.type || 'video/webm' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        el.share.hidden = false;
        el.share.onclick = function () { navigator.share({ files: [file], title: 'Quote video' }).catch(function () {}); };
      } else { el.share.hidden = true; }
    } catch (e) { el.share.hidden = true; }
  }

  /* ---------------------------------------------------------------------------
     UI wiring
     ------------------------------------------------------------------------ */

  function buildThumbnails() {
    BACKGROUNDS.forEach(function (bg, index) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'thumb' + (bg.type ? ' thumb-grad' : '');
      button.setAttribute('role', 'radio');
      button.setAttribute('aria-checked', index === state.bgIndex ? 'true' : 'false');
      button.setAttribute('aria-label', bg.name);
      button.title = bg.name;

      if (bg.type) {
        var sw = document.createElement('span');
        sw.className = 'swatch';
        sw.style.background = bg.css;
        button.appendChild(sw);
      } else {
        var img = document.createElement('img');
        img.src = bg.thumb;
        img.alt = '';
        img.width = 54; img.height = 96;
        img.loading = 'lazy';
        img.decoding = 'async';
        img.draggable = false;
        button.appendChild(img);
      }
      button.addEventListener('click', function () { selectBackground(index); });
      el.thumbs.appendChild(button);
    });
  }

  var imgPromises = [];
  function ensureImage(i) {
    if (BACKGROUNDS[i].type) return Promise.resolve(null);
    if (!imgPromises[i]) {
      imgPromises[i] = loadImage(BACKGROUNDS[i].src).then(function (im) { state.images[i] = im; return im; });
    }
    return imgPromises[i];
  }

  function selectBackground(index) {
    state.bgIndex = index;
    state.bg = BACKGROUNDS[index];
    el.bgName.textContent = state.bg.name;
    Array.prototype.forEach.call(el.thumbs.children, function (child, i) {
      child.setAttribute('aria-checked', i === index ? 'true' : 'false');
    });
    save();

    var done = function () {
      if (state.bgIndex !== index) return;
      state.image = state.images[index] || null;
      if (state.mode !== 'render') resumePreview();
    };
    if (state.bg.type) { state.image = null; done(); return; }
    if (state.images[index]) { done(); return; }
    setStatus('Loading background…');
    ensureImage(index).then(function () { setStatus('Preview loops above. Render when it feels right.'); done(); });
  }

  /* ----- fonts ----- */

  function ensureFont(f) {
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    return document.fonts.load(f.wt + ' 64px ' + f.fam).catch(function () {});
  }

  function buildFonts() {
    FONTS.forEach(function (f, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'font-opt';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', i === state.fontIndex ? 'true' : 'false');
      b.setAttribute('aria-label', f.name);
      var aa = document.createElement('span');
      aa.className = 'font-aa';
      aa.textContent = f.up ? 'AB' : 'Aa';
      aa.style.fontFamily = f.fam + ', ' + f.fb;
      aa.style.fontWeight = f.wt;
      var nm = document.createElement('span');
      nm.className = 'font-nm';
      nm.textContent = f.name;
      b.appendChild(aa); b.appendChild(nm);
      b.addEventListener('click', function () { selectFont(i); });
      el.fonts.appendChild(b);
    });
  }

  function selectFont(i) {
    state.fontIndex = i;
    el.fontName.textContent = FONTS[i].name;
    Array.prototype.forEach.call(el.fonts.children, function (c, k) { c.setAttribute('aria-checked', k === i ? 'true' : 'false'); });
    ensureFont(FONTS[i]).then(function () {
      if (state.fontIndex !== i) return;
      buildTextCache();
      if (state.mode !== 'render') resumePreview();
    });
    save();
  }

  /* ----- saved settings ----- */

  function save() {
    try {
      localStorage.setItem('q2v:v2', JSON.stringify({ f: state.fontIndex, b: state.bgIndex, a: state.anim, s: state.speed, c: state.camera, p: state.posY, d: state.dust, l: state.duration, i: state.ink, h: state.handle, q: state.quote }));
    } catch (e) { /* storage blocked */ }
  }

  function load() {
    try {
      var o = JSON.parse(localStorage.getItem('q2v:v2') || 'null');
      if (!o) return;
      if (FONTS[o.f]) state.fontIndex = o.f;
      if (BACKGROUNDS[o.b]) state.bgIndex = o.b;
      if (['fade', 'blur', 'word'].indexOf(o.a) > -1) state.anim = o.a;
      if ([1, 0.6, 0.4].indexOf(o.s) > -1) state.speed = o.s;
      if (['push', 'pull', 'drift'].indexOf(o.c) > -1) state.camera = o.c;
      if ([0.34, 0.44, 0.53].indexOf(o.p) > -1) state.posY = o.p;
      if (typeof o.d === 'boolean') state.dust = o.d;
      if ([8, 11, 15].indexOf(o.l) > -1) state.duration = o.l;
      if (o.i === 'light' || o.i === 'dark') state.ink = o.i;
      if (typeof o.h === 'string') state.handle = o.h;
      if (typeof o.q === 'string' && o.q.trim()) state.quote = o.q;
    } catch (e) { /* ignore */ }
  }

  function applySaved() {
    el.quote.value = state.quote;
    el.handle.value = state.handle;
    el.fontName.textContent = curFont().name;
    setSegmented(el.anim, 'data-value', state.anim);
    setSegmented(el.speed, 'data-value', state.speed);
    setSegmented(el.camera, 'data-value', state.camera);
    setSegmented(el.pos, 'data-value', state.posY);
    setSegmented(el.dust, 'data-value', state.dust ? 'on' : 'off');
    setSegmented(el.length, 'data-value', state.duration);
    setSegmented(el.ink, 'data-value', state.ink);
    el.stageCaption.textContent = 'Live preview · 9:16 · ' + state.duration + 's clip';
  }

  function setSegmented(group, valueAttribute, value) {
    Array.prototype.forEach.call(group.children, function (button) {
      var isOn = button.getAttribute(valueAttribute) === String(value);
      button.classList.toggle('is-on', isOn);
      button.setAttribute('aria-checked', isOn ? 'true' : 'false');
    });
  }

  function updateLineCounter() {
    var lines = splitQuote(state.quote);
    var typed = (state.quote || '').split('\n').filter(function (l) { return l.trim(); }).length;
    if (typed > MAX_LINES) {
      el.lineCounter.textContent = MAX_LINES + ' of ' + MAX_LINES + ' · extra lines ignored';
    } else {
      el.lineCounter.textContent = lines.length + ' of ' + MAX_LINES + ' line' + (lines.length === 1 ? '' : 's');
    }
  }

  function bindControls() {
    var restart = function () { if (state.mode !== 'render') resumePreview(); };
    var bindSeg = function (group, handler) {
      group.addEventListener('click', function (event) {
        var button = event.target.closest('button');
        if (!button) return;
        var v = button.getAttribute('data-value');
        setSegmented(group, 'data-value', v);
        handler(v);
        save();
      });
    };

    el.quote.addEventListener('input', function () {
      state.quote = el.quote.value;
      updateLineCounter();
      buildTextCache();
      save();
    });

    el.handle.addEventListener('input', function () {
      state.handle = el.handle.value;
      save();
    });

    if (el.shuffle) {
      el.shuffle.addEventListener('click', function () {
        var q;
        do { q = QUOTES[Math.floor(Math.random() * QUOTES.length)]; } while (q === el.quote.value && QUOTES.length > 1);
        el.quote.value = q;
        el.quote.dispatchEvent(new Event('input'));
        restart();
      });
    }

    bindSeg(el.length, function (v) {
      state.duration = parseInt(v, 10);
      el.stageCaption.textContent = 'Live preview · 9:16 · ' + state.duration + 's clip';
      restart();
    });
    bindSeg(el.ink, function (v) {
      state.ink = v;
      buildScrim();
      buildDustSprite();
      buildTextCache();
      restart();
    });
    bindSeg(el.anim, function (v) { state.anim = v; buildTextCache(); restart(); });
    bindSeg(el.speed, function (v) { state.speed = parseFloat(v); restart(); });
    bindSeg(el.camera, function (v) { state.camera = v; restart(); });
    bindSeg(el.pos, function (v) { state.posY = parseFloat(v); buildTextCache(); restart(); });
    bindSeg(el.dust, function (v) { state.dust = v === 'on'; restart(); });

    el.render.addEventListener('click', startRecording);
    el.still.addEventListener('click', saveStill);
  }

  function initExtras() {
    var rm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    var fine = window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches;

    var rot = document.querySelector('.rotator');
    if (rot && !rm) {
      var words = rot.getAttribute('data-words').split('|');
      var wi = 0;
      setInterval(function () {
        rot.classList.add('out');
        setTimeout(function () { wi = (wi + 1) % words.length; rot.textContent = words[wi]; rot.classList.remove('out'); }, 380);
      }, 2600);
    }

    var stage = document.querySelector('.stage');
    if (stage && fine && !rm) {
      stage.addEventListener('mousemove', function (e) {
        var r = stage.getBoundingClientRect();
        var x = (e.clientX - r.left) / r.width - 0.5;
        var y = (e.clientY - r.top) / r.height - 0.5;
        stage.style.setProperty('--ry', (x * 8) + 'deg');
        stage.style.setProperty('--rx', (-y * 6) + 'deg');
      });
      stage.addEventListener('mouseleave', function () {
        stage.style.setProperty('--ry', '0deg');
        stage.style.setProperty('--rx', '0deg');
      });
    }

    // stop drawing when the preview is off-screen or the tab is hidden
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) { state.visible = entries[0].isIntersecting; }, { threshold: 0.01 }).observe(canvas);
    }

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); });
    }
  }

  /* ---------------------------------------------------------------------------
     Scroll reveal
     ------------------------------------------------------------------------ */

  function bindReveal() {
    var items = document.querySelectorAll('.reveal');
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reduced || !('IntersectionObserver' in window)) {
      Array.prototype.forEach.call(items, function (item) { item.classList.add('in'); });
      return;
    }

    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('in');
          observer.unobserve(entry.target);
        }
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });

    Array.prototype.forEach.call(items, function (item) { observer.observe(item); });

    // anything already on screen at load should not wait for a scroll
    requestAnimationFrame(function () {
      items.forEach(function (item) {
        if (item.getBoundingClientRect().top < window.innerHeight * 0.9) {
          item.classList.add('in');
          observer.unobserve(item);
        }
      });
    });
  }

  /* ---------------------------------------------------------------------------
     Boot
     ------------------------------------------------------------------------ */

  function loadImage(src) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { resolve(null); };
      img.src = src;
    });
  }

  function waitForFonts() {
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    return Promise.all([
      document.fonts.load('600 96px "Playfair Display"').catch(function () {}),
      document.fonts.load('500 30px "Inter"').catch(function () {})
    ]).then(function () { return document.fonts.ready.catch(function () {}); });
  }

  function idle(cb) {
    if ('requestIdleCallback' in window) requestIdleCallback(cb, { timeout: 3000 });
    else setTimeout(cb, 1800);
  }

  function boot() {
    var view = document.getElementById('quote');
    state.quote = view.value;
    state.handle = el.handle.value;
    load();
    state.bg = BACKGROUNDS[state.bgIndex];
    setRes(false);

    applySaved();
    buildFonts();
    buildThumbnails();
    bindControls();
    bindReveal();
    updateLineCounter();
    initExtras();

    // only the first background and the current font block the first paint
    Promise.all([waitForFonts(), ensureFont(curFont()), ensureImage(state.bgIndex)]).then(function () {
      buildScrim();
      buildDustSprite();
      buildTextCache();
      state.ready = true;

      el.render.disabled = false;
      el.still.disabled = false;
      el.renderLabel.textContent = 'Render video';

      selectBackground(state.bgIndex);

      if (!canRecord()) {
        el.renderLabel.textContent = 'Render not supported here';
        setStatus(
          'This browser has no MediaRecorder canvas capture (common on older Safari). The preview works, and "Save a still (PNG)" gives you a frame. For video, open this page in Chrome or Edge.',
          'error'
        );
      } else {
        setStatus('Preview loops above. Render when it feels right.');
      }

      // everything else loads quietly once the page is already usable
      idle(function () {
        BACKGROUNDS.forEach(function (b, i) { ensureImage(i); });
        FONTS.forEach(function (f) { ensureFont(f); });
      });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
