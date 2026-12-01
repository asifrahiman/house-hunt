// POST /api/resolve { pin, url } -> { lat, lng } for a Google Maps link, including short maps.app.goo.gl links
import { pinOk, body, resolveMapLink } from './_lib.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const b = body(req);
  if (!pinOk(b.pin)) return res.status(401).json({ error: 'PIN_INVALID' });
  const c = await resolveMapLink(b.url);
  if (c) return res.status(200).json(c);
  return res.status(422).json({ error: 'Could not find a location in that link' });
}
