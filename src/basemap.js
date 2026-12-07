// Base map: crisp vector map (OpenFreeMap, built from OpenStreetMap data) drawn by
// MapLibre underneath Leaflet. Leaflet still handles panning, zooming and our pins;
// MapLibre just follows Leaflet's view. Falls back to standard OSM raster tiles
// when WebGL or the vector tiles aren't available.
import L from 'leaflet';

// OSM Bright (OpenMapTiles' standard high-legibility style), served free by OpenFreeMap.
const STYLE_URL = 'https://tiles.openfreemap.org/styles/bright';
const VECTOR_ATTRIBUTION =
  '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> ' +
  '<a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> ' +
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';

// Leaflet uses 256 px tiles, MapLibre 512 px: MapLibre zoom = Leaflet zoom - 1.
const ZOOM_OFFSET = -1;

// ---------- Cartoon day palette (night is derived from it) ----------
const PALETTE = [
  [/^background$/, '#f3efe6'],
  [/^landuse-(residential|suburb)$/, 'hsla(38, 35%, 90%, 0.55)'],
  [/^landuse-school$/, '#e6e1ff'],
  [/^(park|landcover-grass|landcover-grass-park)$/, '#c6e9b1'],
  [/^landcover-wood$/, '#aedd94'],
  [/^water(-intermittent)?$/, '#8fd3f4'],
  [/^waterway/, '#78c6ec'],
  [/^building$/, '#d9cfc1'],        // building "sides" (Bright offsets building-top to fake 3D)
  [/^building-top$/, '#f6f1e9'],
  [/^(highway|bridge|tunnel)-minor-casing$/, '#d8d0c2'],
  [/^(highway|bridge|tunnel)-minor$/, '#ffffff'],
  [/^(highway|bridge|tunnel)-secondary-tertiary-casing$/, '#e3c36d'],
  [/^(highway|bridge|tunnel)-secondary-tertiary$/, '#fff1b8'],
  [/^(highway|bridge|tunnel)-(primary|trunk|trunk-primary|link)-casing$/, '#e0a82e'],
  [/^(highway|bridge|tunnel)-(primary|trunk|trunk-primary|link)$/, '#ffd45a'],
  [/^(highway|bridge|tunnel)-motorway(-link)?-casing$/, '#e3793a'],
  [/^(highway|bridge|tunnel)-motorway(-link)?$/, '#ff9e5e'],
];
function paletteFor(id) {
  for (const [re, c] of PALETTE) if (re.test(id)) return c;
  return null;
}

/** Multiply the widths in a zoom-interpolated line-width expression. */
function scaleWidth(expr, k) {
  if (typeof expr === 'number') return expr * k;
  if (!Array.isArray(expr) || expr[0] !== 'interpolate') return expr;
  return expr.map((v, i) => (i >= 4 && i % 2 === 0 && typeof v === 'number' ? v * k : v));
}

/** Waze-like tuning: clear road hierarchy, almost no POI clutter, parking stays. */
function tuneStyle(style) {
  const hide = new Set([
    'building-3d', 'poi_r20', 'poi_r7', 'poi_transit', 'natural_earth', 'airport',
    // Road-number shields: their upstream filters log warnings and never match here.
    'highway-shield-non-us', 'highway-shield-us-interstate', 'road_shield_us',
  ]);
  const layers = [];
  for (const layer of style.layers) {
    if (hide.has(layer.id)) continue;
    if (layer.id === 'poi_r1') {
      // Keep only parking icons: the one kind of point that matters here.
      layers.push({
        ...layer,
        id: 'poi_parking',
        minzoom: 15,
        filter: ['all', ['match', ['geometry-type'], ['MultiPoint', 'Point'], true, false], ['==', ['get', 'class'], 'parking']],
      });
      continue;
    }
    const paint = { ...layer.paint };
    const color = ['fill', 'line', 'background'].includes(layer.type) ? paletteFor(layer.id) : null;
    if (color) {
      const key = layer.type === 'line' ? 'line-color' : layer.type === 'background' ? 'background-color' : 'fill-color';
      paint[key] = color;
    }
    // Chunkier roads, like a navigation app.
    if (layer.type === 'line' && /^(highway|bridge|tunnel)-/.test(layer.id) && !/path|rail/.test(layer.id) && paint['line-width']) {
      paint['line-width'] = scaleWidth(paint['line-width'], 1.35);
    }
    layers.push({ ...layer, paint });
    // Outline campus areas (RIT Kosovo shows up as a school area in OpenStreetMap).
    if (layer.id === 'landuse-school') {
      layers.push({
        id: 'landuse-school-outline', type: 'line', source: layer.source, 'source-layer': layer['source-layer'],
        filter: layer.filter, minzoom: 13,
        paint: { 'line-color': '#8a7ff6', 'line-width': 2, 'line-dasharray': [2, 1.5] },
      });
    }
  }
  return { ...style, layers };
}

// ---------- Label legibility ----------
// Upstream street names are mid-grey (#666) with no halo, so they vanish over grey
// roads and buildings. Use the Google/Waze approach instead: near-black text with a
// solid white halo by day, near-white text with a dark halo at night.
export const LABEL_COLORS = {
  day: { text: '#15171a', water: '#1d3f8f', halo: '#ffffff' },
  night: { text: '#f3f4f6', water: '#a9c8ff', halo: '#16181c' },
};

function boostLabels(style, mode) {
  const c = LABEL_COLORS[mode];
  return {
    ...style,
    layers: style.layers.map((layer) => {
      if (layer.type !== 'symbol' || !layer.layout?.['text-field']) return layer;
      const isWater = /water|waterway/.test(layer.id);
      return {
        ...layer,
        paint: {
          ...layer.paint,
          'text-color': isWater ? c.water : c.text,
          'text-halo-color': c.halo,
          'text-halo-width': mode === 'night' ? 2.5 : 2,
          'text-halo-blur': 0,
        },
      };
    }),
  };
}

// ---------- Night palette ----------
// Turns the day style into a Waze-like night style: dark ground, roads LIGHTER than
// the ground (a plain invert would make them darker), light labels, hues kept.
function parseColor(str) {
  if (typeof str !== 'string') return null;
  let m;
  if ((m = /^#([0-9a-f]{3,8})$/i.exec(str))) {
    let h = m[1];
    if (h.length <= 4) h = [...h].map((c) => c + c).join('');
    const n = parseInt(h.slice(0, 6), 16);
    const a = h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1;
    return rgbToHsl((n >> 16) & 255, (n >> 8) & 255, n & 255, a);
  }
  if ((m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/i.exec(str))) {
    return rgbToHsl(+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]);
  }
  if ((m = /^hsla?\(\s*([\d.]+)[,\s]+([\d.]+)%[,\s]+([\d.]+)%(?:[,\s/]+([\d.]+))?\s*\)$/i.exec(str))) {
    return { h: +m[1], s: +m[2], l: +m[3], a: m[4] === undefined ? 1 : +m[4] };
  }
  return null;
}

function rgbToHsl(r, g, b, a) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return { h, s: s * 100, l: l * 100, a };
}

const NIGHT = {
  fill: ({ l }) => 9 + (100 - l) * 0.55,   // ground, parks, water, buildings
  line: ({ l }) => 13 + l * 0.15,          // roads just a bit lighter than the ground, so white labels pop
  text: ({ l }) => 100 - l * 0.45,         // dark labels -> light labels
  halo: ({ l }) => 9 + (100 - l) * 0.1,    // white halos -> dark halos
};
const PAINT_KIND = {
  'background-color': 'fill', 'fill-color': 'fill', 'fill-outline-color': 'fill',
  'fill-extrusion-color': 'fill', 'line-color': 'line', 'text-color': 'text',
  'text-halo-color': 'halo', 'icon-halo-color': 'halo',
};

function nightColor(value, kind) {
  if (Array.isArray(value)) return value.map((v) => nightColor(v, kind)); // walk expressions
  const c = parseColor(value);
  if (!c) return value;
  const l = Math.max(0, Math.min(100, NIGHT[kind](c)));
  const s = c.s * (kind === 'line' ? 0.7 : 0.35); // muted ground colours (no brown buildings)
  return `hsla(${c.h.toFixed(1)}, ${s.toFixed(1)}%, ${l.toFixed(1)}%, ${c.a})`;
}

function toNight(style) {
  return {
    ...style,
    layers: style.layers.map((layer) => {
      if (!layer.paint) return layer;
      const paint = {};
      for (const [k, v] of Object.entries(layer.paint)) paint[k] = PAINT_KIND[k] ? nightColor(v, PAINT_KIND[k]) : v;
      return { ...layer, paint };
    }),
  };
}

const darkQuery = matchMedia('(prefers-color-scheme: dark)');

function webglAvailable() {
  try {
    const c = document.createElement('canvas');
    return Boolean(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

/** A Leaflet layer that keeps a non-interactive MapLibre map in sync with the Leaflet view. */
const VectorLayer = L.Layer.extend({
  initialize(options) {
    L.setOptions(this, options);
  },

  onAdd(map) {
    this._el = L.DomUtil.create('div', 'vector-base');
    map.getPane('tilePane').appendChild(this._el);
    this._size();
    this._place();
    const c = map.getCenter();
    const { maplibregl } = this.options;
    this._gl = new maplibregl.Map({
      container: this._el,
      style: this.options.style,
      center: [c.lng, c.lat],
      zoom: map.getZoom() + ZOOM_OFFSET,
      interactive: false,
      attributionControl: false,
      fadeDuration: 0,
      // iPhones are 3x displays: drawing the map at 2x cuts the pixels per frame by
      // 2.25x and still looks sharp. Biggest single win for smooth panning.
      pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
      renderWorldCopies: false,
    });
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('vector style load timed out')), 25000); // generous for slow mobile data
      this._gl.once('load', () => { clearTimeout(timer); resolve(); });
    });
    map.on('move zoom viewreset moveend zoomend', this._sync, this);
    map.on('zoomanim', this._zoomAnim, this);
    map.on('resize', this._resize, this);
  },

  onRemove(map) {
    map.off('move zoom viewreset moveend zoomend', this._sync, this);
    map.off('zoomanim', this._zoomAnim, this);
    map.off('resize', this._resize, this);
    this._gl.remove();
    this._el.remove();
  },

  // Size only changes on resize (setting it every frame forced a page re-layout).
  _size() {
    const size = this._map.getSize();
    this._el.style.width = `${size.x}px`;
    this._el.style.height = `${size.y}px`;
  },

  // Keep the canvas pinned to the viewport while Leaflet's map pane moves (transform only).
  _place() {
    L.DomUtil.setPosition(this._el, this._map.containerPointToLayerPoint([0, 0]));
  },

  _sync() {
    if (!this._gl) return;
    this._place();
    const c = this._map.getCenter();
    this._gl.jumpTo({ center: [c.lng, c.lat], zoom: this._map.getZoom() + ZOOM_OFFSET });
  },

  // Leaflet animates button/double-tap zooms with CSS; follow along smoothly.
  _zoomAnim(e) {
    this._gl.easeTo({
      center: [e.center.lng, e.center.lat],
      zoom: e.zoom + ZOOM_OFFSET,
      duration: 250,
      easing: (t) => 1 - (1 - t) ** 3,
    });
  },

  _resize() {
    this._size();
    this._place();
    this._gl.resize();
    this._sync();
  },
});

function addRasterFallback(map) {
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    className: 'raster-base',
    attribution: OSM_ATTRIBUTION,
  }).addTo(map);
}

/** Adds the base map to a Leaflet map. Resolves to 'vector' or 'raster'. */
export async function addBaseMap(map) {
  let layer;
  try {
    if (!webglAvailable()) throw new Error('WebGL not available');
    const [mod, styleJson, worker] = await Promise.all([
      import('maplibre-gl'),
      fetch(STYLE_URL).then((r) => {
        if (!r.ok) throw new Error(`style HTTP ${r.status}`);
        return r.json();
      }),
      // MapLibre computes its worker URL at runtime, which bundlers can't see,
      // so ship the (self-contained) worker file explicitly and point MapLibre at it.
      import('maplibre-gl/dist/maplibre-gl-worker.mjs?url'),
      import('maplibre-gl/dist/maplibre-gl.css'),
    ]);
    const maplibregl = mod.default || mod;
    maplibregl.setWorkerUrl(worker.default);
    const tuned = tuneStyle(styleJson);
    const day = boostLabels(tuned, 'day');
    const night = boostLabels(toNight(tuned), 'night');
    const pick = () => (darkQuery.matches ? night : day);
    layer = new VectorLayer({ maplibregl, style: pick(), attribution: VECTOR_ATTRIBUTION }).addTo(map);
    await layer.ready;
    darkQuery.addEventListener('change', () => layer._gl.setStyle(pick())); // follow system theme live
    return 'vector';
  } catch (err) {
    console.warn('Vector map unavailable, using OpenStreetMap raster tiles:', err.message);
    if (layer) map.removeLayer(layer);
    addRasterFallback(map);
    return 'raster';
  }
}
