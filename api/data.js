// GET  /api/data                -> { houses, settings, version }
// GET  /api/data?since=N        -> { changed:false, version } when nothing changed (cheap live check)
// POST /api/data { pin, action } -> same shape as GET after the change
import { redis, K, str, num, parse, newId, pinOk, body, noStorage, bump, DEFAULT_OFFICE, resolveMapLink, commute } from './_lib.js';

const STATUSES = ['new', 'shortlisted', 'visit', 'visited', 'final', 'unavailable', 'rejected'];
const PARKING = ['', 'none', 'bike', 'car', 'both'];
const FURNISH = ['', 'unfurnished', 'semi', 'full'];
const CONTACT = ['', 'owner', 'broker'];

// First run: fill in the default office (resolving its map link once) if Settings has none
let officeTried = false;
async function ensureOffice(settings) {
  if (settings.officeLat || officeTried) return settings;
  officeTried = true;
  const c = await resolveMapLink(DEFAULT_OFFICE.link);
  const v = { officeName: settings.officeName || DEFAULT_OFFICE.name, officeLink: settings.officeLink || DEFAULT_OFFICE.link };
  if (c) { v.officeLat = String(c.lat); v.officeLng = String(c.lng); }
  await redis.hset(K.settings, v);
  if (c) await redis.incr(K.version);
  return { ...settings, ...v };
}

async function readAll() {
  const [h, s, v] = await Promise.all([redis.hgetall(K.houses), redis.hgetall(K.settings), redis.get(K.version)]);
  let version = Number(v) || 0;
  if (!version) { await redis.set(K.version, 1, { nx: true }); version = Number(await redis.get(K.version)) || 1; }
  const settings = {};
  for (const [k, val] of Object.entries(s || {})) settings[k] = String(val);
  Object.assign(settings, await ensureOffice(settings));
  return {
    version,
    houses: Object.entries(h || {}).map(([id, val]) => ({ ...parse(val), id })),
    settings,
  };
}

function cleanHouse(x, prev = {}) {
  const tri = (v) => (v === true || v === 'yes' ? true : v === false || v === 'no' ? false : null);
  const lat = num(x.lat), lng = num(x.lng);
  return {
    title: str(x.title, 120), locality: str(x.locality, 120),
    status: STATUSES.includes(x.status) ? x.status : 'new',
    priority: Math.max(0, Math.min(99, Math.round(Number(x.priority) || 0))),
    rent: num(x.rent), maintenance: num(x.maintenance), deposit: num(x.deposit),
    bhk: str(x.bhk, 10), sqft: num(x.sqft), floor: str(x.floor, 30),
    furnishing: FURNISH.includes(x.furnishing) ? x.furnishing : '',
    parking: PARKING.includes(x.parking) ? x.parking : '',
    gated: tri(x.gated),
    contactType: CONTACT.includes(x.contactType) ? x.contactType : '',
    contactName: str(x.contactName, 80), contactPhone: str(x.contactPhone, 30),
    mapLink: str(x.mapLink, 1000), lat: lat !== null && Math.abs(lat) <= 90 ? lat : null, lng: lng !== null && Math.abs(lng) <= 180 ? lng : null,
    listingLink: str(x.listingLink, 1000),
    walkMin: num(x.walkMin),
    availableFrom: str(x.availableFrom, 10), visitAt: str(x.visitAt, 16),
    notes: str(x.notes, 3000),
    photos: Array.isArray(prev.photos) ? prev.photos : [],
    // calculated commute (kept until the location or office changes)
    autoWalkMin: prev.autoWalkMin ?? null, routeKm: prev.routeKm ?? null, roadKm: prev.roadKm ?? null,
    autoBusMin: prev.autoBusMin ?? null, busSource: prev.busSource || '',
    commuteSource: prev.commuteSource || '', commuteAt: prev.commuteAt || '', commuteError: prev.commuteError || '', commuteFor: prev.commuteFor || '',
    created: prev.created || new Date().toISOString(),
    updated: new Date().toISOString(),
  };
}

async function getHouse(id) {
  const v = await redis.hget(K.houses, id);
  return v ? parse(v) : null;
}

async function getOffice() {
  const s = await ensureOffice((await redis.hgetall(K.settings)) || {});
  const lat = Number(s.officeLat), lng = Number(s.officeLng);
  return s.officeLat && s.officeLng && isFinite(lat) && isFinite(lng) ? { lat, lng } : null;
}
// Works out the walking route when the house or office location changed
async function withCommute(h, office, force) {
  if (!office || h.lat == null || h.lng == null) return h;
  const key = `${h.lat},${h.lng}>${office.lat},${office.lng}`;
  if (!force && h.commuteFor === key && h.commuteSource && !h.commuteError && h.autoBusMin != null) return h;
  return { ...h, ...(await commute({ lat: h.lat, lng: h.lng }, office)), commuteFor: key };
}

const actions = {
  async saveHouse({ house }) {
    const id = str(house?.id, 40) || newId();
    const prev = (await getHouse(id)) || {};
    let h = cleanHouse(house || {}, prev);
    if (!h.title && !h.locality) throw Object.assign(new Error('Give the house a name or locality'), { status: 400 });
    const office = await getOffice();
    if (h.lat == null && h.mapLink) { const c = await resolveMapLink(h.mapLink, office); if (c) { h.lat = c.lat; h.lng = c.lng; } }
    h = await withCommute(h, office, false);
    await redis.hset(K.houses, { [id]: JSON.stringify(h) });
    return id;
  },
  // "Recalculate" button: one house, or every house (after the office moves)
  async recalcCommute({ id }) {
    const office = await getOffice();
    if (!office) throw Object.assign(new Error('Set the office location in Settings first'), { status: 400 });
    const all = Object.entries((await redis.hgetall(K.houses)) || {}).map(([k, v]) => [k, parse(v)]);
    const list = id ? all.filter(([k]) => k === id) : all.filter(([, h]) => h.lat != null);
    const upd = {};
    for (let i = 0; i < list.length; i += 4) {
      const chunk = await Promise.all(list.slice(i, i + 4).map(async ([k, h]) => [k, await withCommute(h, office, true)]));
      chunk.forEach(([k, h]) => { upd[k] = JSON.stringify(h); });
    }
    if (Object.keys(upd).length) await redis.hset(K.houses, upd);
  },
  async patchHouse({ id, patch }) {
    const prev = await getHouse(str(id, 40));
    if (!prev) return;
    const next = { ...prev, updated: new Date().toISOString() };
    if (patch && STATUSES.includes(patch.status)) next.status = patch.status;
    if (patch && patch.priority !== undefined) next.priority = Math.max(0, Math.min(99, Math.round(Number(patch.priority) || 0)));
    if (patch && Array.isArray(patch.photos)) next.photos = patch.photos.filter((p) => prev.photos?.includes(p)); // reorder/remove only
    await redis.hset(K.houses, { [id]: JSON.stringify(next) });
  },
  async deleteHouse({ id }) {
    const prev = await getHouse(str(id, 40));
    if (!prev) return;
    const p = redis.pipeline();
    (prev.photos || []).forEach((pid) => p.del(K.photo(pid)));
    p.hdel(K.houses, id);
    await p.exec();
  },
  async saveSetting({ key, value }) {
    if (!['officeName', 'officeLink', 'officeLat', 'officeLng'].includes(key)) throw Object.assign(new Error('Unknown setting'), { status: 400 });
    await redis.hset(K.settings, { [key]: str(value, 1000) });
  },
  async saveSettings({ values }) {
    const allowed = ['officeName', 'officeLink', 'officeLat', 'officeLng'];
    const v = Object.fromEntries(Object.entries(values || {}).filter(([k]) => allowed.includes(k)).map(([k, x]) => [k, str(x, 1000)]));
    if (Object.keys(v).length) await redis.hset(K.settings, v);
  },
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!redis) return noStorage(res);
  try {
    if (req.method === 'GET') {
      if (req.query?.since !== undefined) {
        const v = Number(await redis.get(K.version)) || 0;
        if (v > 0 && String(v) === String(req.query.since)) return res.status(200).json({ changed: false, version: v });
      }
      return res.status(200).json(await readAll());
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const b = body(req);
    if (b.action === 'checkPin') return res.status(200).json({ ok: pinOk(b.pin) });
    if (!pinOk(b.pin)) return res.status(401).json({ error: 'PIN_INVALID' });
    const fn = actions[b.action];
    if (!fn) return res.status(400).json({ error: 'Unknown action' });
    const savedId = await fn(b);
    await bump();
    return res.status(200).json({ ...(await readAll()), savedId: savedId || null });
  } catch (e) {
    console.error(e);
    return res.status(e.status || 500).json({ error: e.status ? e.message : 'Server error' });
  }
}
