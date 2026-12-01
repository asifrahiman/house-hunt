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

export function coordsFrom(text) {
  let s = String(text || '');
  try { s = decodeURIComponent(s); } catch {}
  const pats = [
    /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/,
    /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,
    /[?&](?:q|query|ll|destination|center|daddr)=(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/,
    /(?:^|[^\d.])(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})/,
  ];
  for (const p of pats) { const m = s.match(p); if (m) return { lat: Number(m[1]), lng: Number(m[2]) }; }
  return null;
}

const MAPS_HOSTS = /(^|\.)(goo\.gl|google\.com|google\.co\.in)$/i;
// Follows Google Maps short links (maps.app.goo.gl) to find the coordinates
export async function resolveMapLink(link) {
  let u;
  try { u = new URL(String(link || '')); } catch { return coordsFrom(link); }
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
