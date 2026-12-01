// GET  /api/photo?id=...                       -> the image (cached by the browser for a year)
// POST /api/photo { pin, houseId, type, data }  -> adds a photo (data = base64, already resized on the phone)
// POST /api/photo { pin, houseId, remove: id }  -> removes a photo
import { redis, K, str, parse, newId, pinOk, body, noStorage, bump } from './_lib.js';

export const config = { api: { bodyParser: { sizeLimit: '4mb' } } };
const TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export default async function handler(req, res) {
  if (!redis) return noStorage(res);
  try {
    if (req.method === 'GET') {
      const id = str(req.query?.id, 40);
      const v = id ? await redis.get(K.photo(id)) : null;
      if (!v) return res.status(404).end();
      const p = parse(v);
      res.setHeader('Content-Type', TYPES.includes(p.type) ? p.type : 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return res.status(200).send(Buffer.from(p.data, 'base64'));
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const b = body(req);
    if (!pinOk(b.pin)) return res.status(401).json({ error: 'PIN_INVALID' });
    const houseId = str(b.houseId, 40);
    const raw = await redis.hget(K.houses, houseId);
    if (!raw) return res.status(404).json({ error: 'House not found' });
    const house = parse(raw);
    house.photos = Array.isArray(house.photos) ? house.photos : [];

    if (b.remove) {
      const pid = str(b.remove, 40);
      house.photos = house.photos.filter((x) => x !== pid);
      await Promise.all([redis.del(K.photo(pid)), redis.hset(K.houses, { [houseId]: JSON.stringify(house) })]);
      await bump();
      return res.status(200).json({ ok: true });
    }

    const type = TYPES.includes(b.type) ? b.type : 'image/jpeg';
    const data = String(b.data || '').replace(/^data:[^,]+,/, '');
    if (!data || data.length > 3_500_000) return res.status(400).json({ error: 'Photo is missing or too large' });
    if (house.photos.length >= 12) return res.status(400).json({ error: 'A house can have up to 12 photos' });
    const pid = newId();
    await redis.set(K.photo(pid), JSON.stringify({ type, data }));
    house.photos.push(pid);
    house.updated = new Date().toISOString();
    await redis.hset(K.houses, { [houseId]: JSON.stringify(house) });
    await bump();
    return res.status(200).json({ id: pid });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error' });
  }
}
