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
    // Keep OSM Bright's light background and road colours; only make main roads a
    // touch stronger and shade campus areas so they're easy to spot.
    if (/^(road|bridge|tunnel)_trunk_primary$/.test(layer.id)) paint['line-color'] = '#ffd96a';
    if (/^(road|bridge|tunnel)_motorway$/.test(layer.id)) paint['line-color'] = '#f9a65a';
    if (layer.id === 'landuse_school') paint['fill-color'] = '#e9e4f5';
    layers.push({ ...layer, paint });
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
    });
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('vector style load timed out')), 10000);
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

  // Keep the canvas pinned to the viewport while Leaflet's map pane moves.
  _place() {
    const size = this._map.getSize();
    this._el.style.width = `${size.x}px`;
    this._el.style.height = `${size.y}px`;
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
