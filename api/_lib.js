// Shared helpers for the House Hunt API (files starting with _ are not routes on Vercel)
import { Redis } from '@upstash/redis';
import { timingSafeEqual } from 'node:crypto';

// Vercel names these differently depending on how the database was connected
// (KV_REST_API_URL, UPSTASH_REDIS_REST_URL, or with a custom prefix like STORAGE_KV_REST_API_URL)
function envEnding(...suffixes) {
  for (const sfx of suffixes) {
    if (process.env[sfx]) return process.env[sfx];
    const k = Object.keys(process.env).find((n) => n.endsWith('_' + sfx) && process.env[n]);
    if (k) return process.env[k];
  }
  return '';
}
const url = envEnding('UPSTASH_REDIS_REST_URL', 'KV_REST_API_URL');
const token = envEnding('UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_TOKEN');
export const redis = url && token ? new Redis({ url, token }) : null;

// All keys use the hh: prefix, so this can share a database with other apps
export const K = {
  houses: 'hh:houses',     // hash: id -> house JSON
  settings: 'hh:settings', // hash: key -> value
  version: 'hh:version',   // number, bumped on every change (for live sync)
  photo: (id) => 'hh:photo:' + id, // string: JSON {type, data(base64)}
};

export const str = (v, max = 500) => String(v ?? '').slice(0, max).trim();
export const num = (v) => { const n = Number(String(v ?? '').replace(/[, ]/g, '')); return Number.isFinite(n) && String(v ?? '').trim() !== '' ? n : null; };
export const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
export const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

export function pinOk(pin) {
  const real = process.env.EDIT_PIN || '';
  if (!real) return false;
  const a = Buffer.from(String(pin ?? '')), b = Buffer.from(real);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function body(req) {
  return typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
}

export function noStorage(res) {
  return res.status(500).json({ error: 'Storage is not connected. Connect Upstash Redis in Vercel → Storage, then redeploy.' });
}

export async function bump() { await redis.incr(K.version); }

// Office used when none has been saved in Settings yet
export const DEFAULT_OFFICE = { name: 'Kochi office', link: 'https://maps.app.goo.gl/uVtoTpmHDJgw3XXu9?g_st=ac' };

// ---------- Plus Codes (the short codes Google Maps shows, e.g. "7JW6+XR Kakkanad") ----------
const OLC="23456789CFGHJMPQRVWX",OLC_RES=[20,1,0.05,0.0025,0.000125];
export function olcEncode(lat,lng){
  lat=Math.min(Math.max(lat,-90),89.9999999)+90;lng=((lng+180)%360+360)%360;let c="";
  for(const r of OLC_RES){const a=Math.floor(lat/r),b=Math.floor(lng/r);lat-=a*r;lng-=b*r;c+=OLC[a]+OLC[b];if(c.length===8)c+="+"}
  return c;
}
function olcDecode(code){
  const s=code.toUpperCase().replace("+","");let lat=-90,lng=-180,la=20,ln=20;
  for(let i=0;i<Math.min(s.length,10);i+=2){la=ln=OLC_RES[i/2];lat+=OLC.indexOf(s[i])*la;lng+=OLC.indexOf(s[i+1])*ln}
  for(let i=10;i<s.length;i++){la/=5;ln/=4;const d=OLC.indexOf(s[i]);lat+=Math.floor(d/4)*la;lng+=(d%4)*ln}
  return {lat:lat+la/2,lng:lng+ln/2};
}
// Short codes need a nearby reference point; the office (or central Kochi) is used
export function plusCodeToCoords(text,ref){
  const m=String(text||"").toUpperCase().match(/(?:^|[^A-Z0-9])([23456789CFGHJMPQRVWX]{2,8}\+[23456789CFGHJMPQRVWX]{0,3})(?![A-Z0-9])/);
  if(!m)return null;
  let code=m[1];const sep=code.indexOf("+");if(sep%2)return null;
  if(sep<8){
    ref=ref||{lat:9.98,lng:76.29};const pad=8-sep,res=Math.pow(20,2-pad/2);
    code=olcEncode(ref.lat,ref.lng).replace("+","").slice(0,pad)+code.replace("+","");code=code.slice(0,8)+"+"+code.slice(8);
    const c=olcDecode(code);
    if(c.lat-ref.lat>res/2)c.lat-=res;else if(ref.lat-c.lat>res/2)c.lat+=res;
    if(c.lng-ref.lng>res/2)c.lng-=res;else if(ref.lng-c.lng>res/2)c.lng+=res;
    return {lat:+c.lat.toFixed(6),lng:+c.lng.toFixed(6)};
  }
  const c=olcDecode(code);return {lat:+c.lat.toFixed(6),lng:+c.lng.toFixed(6)};
}

// Reads coordinates out of a Google Maps URL (or page). Only patterns Google uses for the
// place itself are trusted; "loose" also accepts plain "lat, lng" typed by the person.
export function coordsFrom(text, loose = false) {
  let s = String(text || '');
  try { s = decodeURIComponent(s); } catch {}
  const pats = [
    /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/,                                  // place pin
    /[?&;](?:q|query|ll|destination|daddr)=(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/, // ?q=lat,lng
    /staticmap\?center=(-?\d{1,2}\.\d+)(?:,|%2C)(-?\d{1,3}\.\d+)/i,               // preview image on place pages
    /\/@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,                                      // map view centre
  ];
  if (loose) pats.push(/^\s*(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})\s*$/);
  for (const p of pats) {
    const m = s.match(p);
    if (m) { const lat = Number(m[1]), lng = Number(m[2]); if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng)) return { lat, lng }; }
  }
  return null;
}

// Plain address (no link, code or coordinates): look it up on OpenStreetMap, preferring places near the office
export async function geocode(text, ref) {
  const q = String(text || '').trim();
  if (q.length < 4) return null;
  const near = ref || { lat: 9.98, lng: 76.29 };
  const vb = [near.lng - 0.4, near.lat + 0.4, near.lng + 0.4, near.lat - 0.4].join(',');
  const tries = [q, q.split(',').slice(-4).join(',')]; // full address, then just the last parts (area, city, state, PIN)
  for (const t of [...new Set(tries)]) {
    try {
      const u = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=in&viewbox=${vb}&q=${encodeURIComponent(t)}`;
      const r = await fetch(u, { headers: { 'User-Agent': 'HouseHunt/1.0 (personal app)', 'Accept-Language': 'en' }, signal: AbortSignal.timeout(8000) });
      const j = await r.json();
      if (j && j[0]) return { lat: Number(j[0].lat), lng: Number(j[0].lon), approx: true };
    } catch (e) { console.error(e); }
  }
  return null;
}

const MAPS_HOSTS = /(^|\.)(goo\.gl|google\.com|google\.co\.in)$/i;
// Follows Google Maps short links (maps.app.goo.gl) to find the coordinates
export async function resolveMapLink(link, ref) {
  let u;
  try { u = new URL(String(link || '')); } catch { return coordsFrom(link, true) || plusCodeToCoords(link, ref) || geocode(link, ref); }
  const direct = coordsFrom(u.href);
  if (direct) return direct;
  if (!MAPS_HOSTS.test(u.hostname)) return null;
  try {
    let cur = u.href;
    for (let i = 0; i < 6; i++) {
      const r = await fetch(cur, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (HouseHunt link resolver)' } });
      const loc = r.headers.get('location');
      if (loc) { cur = new URL(loc, cur).href; const c = coordsFrom(cur); if (c) return c; continue; }
      const c = coordsFrom((await r.text()).slice(0, 400000));
      if (c) return c;
      break;
    }
  } catch (e) { console.error(e); }
  return null;
}

// ---------- commute times ----------
// Walking: OpenStreetMap's free foot router, timed at a relaxed 4.5 km/h.
// Bus: Google's real bus times when GOOGLE_MAPS_API_KEY is set in Vercel; otherwise an estimate
// from the road distance (10 min to walk to the stop and wait, then 18 km/h, typical for Kochi buses).
async function osmRoute(profile, from, to) {
  const path = profile === 'foot' ? 'routed-foot/route/v1/foot' : 'routed-car/route/v1/driving';
  const u = `https://routing.openstreetmap.de/${path}/${from.lng},${from.lat};${to.lng},${to.lat}?overview=false`;
  const r = await fetch(u, { headers: { 'User-Agent': 'HouseHunt/1.0 (personal app)' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('Route service returned ' + r.status);
  const j = await r.json();
  return j.routes && j.routes[0] ? j.routes[0].distance / 1000 : null;
}

function nextWeekdayMorningIST() {
  const now = new Date(), ist = new Date(now.getTime() + 5.5 * 3600e3);
  const d = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), 3, 30)); // 9:00 IST
  while (d <= now || [0, 6].includes(new Date(d.getTime() + 5.5 * 3600e3).getUTCDay())) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString();
}
async function googleBus(from, to) {
  const r = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': process.env.GOOGLE_MAPS_API_KEY, 'X-Goog-FieldMask': 'routes.duration' },
    body: JSON.stringify({
      origin: { location: { latLng: { latitude: from.lat, longitude: from.lng } } },
      destination: { location: { latLng: { latitude: to.lat, longitude: to.lng } } },
      travelMode: 'TRANSIT', departureTime: nextWeekdayMorningIST(), transitPreferences: { allowedTravelModes: ['BUS'] },
    }),
    signal: AbortSignal.timeout(8000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message || 'Google returned ' + r.status);
  const d = j.routes && j.routes[0] && j.routes[0].duration;
  return d ? Math.round(Number(String(d).replace('s', '')) / 60) : null;
}
const busEstimate = (roadKm) => Math.max(10, Math.round((10 + (roadKm / 18) * 60) / 5) * 5);

function straightKm(a, b) {
  const R = 6371, t = (x) => (x * Math.PI) / 180, dLa = t(b.lat - a.lat), dLo = t(b.lng - a.lng);
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(t(a.lat)) * Math.cos(t(b.lat)) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
export const MAX_KM = 60; // anything farther than this from the office is treated as a wrong location

export async function commute(from, to) {
  const out = { autoWalkMin: null, routeKm: null, roadKm: null, autoBusMin: null, busSource: '', commuteSource: 'osm', commuteAt: new Date().toISOString(), commuteError: '' };
  const sk = straightKm(from, to);
  if (sk > MAX_KM) { out.commuteError = `Location is ${Math.round(sk)} km from the office. Check the map link.`; return out; }
  const [walk, road, gbus] = await Promise.allSettled([
    osmRoute('foot', from, to), osmRoute('car', from, to),
    process.env.GOOGLE_MAPS_API_KEY ? googleBus(from, to) : Promise.resolve(null),
  ]);
  if (walk.status === 'fulfilled' && walk.value != null) { out.routeKm = walk.value; out.autoWalkMin = Math.round((walk.value / 4.5) * 60); }
  if (road.status === 'fulfilled' && road.value != null) out.roadKm = road.value;
  if (gbus.status === 'fulfilled' && gbus.value != null) { out.autoBusMin = gbus.value; out.busSource = 'google'; }
  else { out.autoBusMin = busEstimate(out.roadKm ?? sk * 1.35); out.busSource = 'estimate'; }
  if (walk.status === 'rejected' && road.status === 'rejected') out.commuteError = 'Route service unavailable, try Recalculate later';
  return out;
}
