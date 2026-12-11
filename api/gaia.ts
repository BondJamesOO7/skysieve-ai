import { queryGaiaOnly } from './_lib/crossmatch.js'
import type { SimbadMatch } from './_lib/types.js'

export const config = {
  maxDuration: 30,
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'Use GET or POST' })
  }

  const ra = Number(req.method === 'POST' ? req.body?.ra : req.query?.ra)
  const dec = Number(req.method === 'POST' ? req.body?.dec : req.query?.dec)
  const simbadMatches = (req.method === 'POST' && Array.isArray(req.body?.simbadMatches)
    ? req.body.simbadMatches
    : []) as SimbadMatch[]

  if (!Number.isFinite(ra) || !Number.isFinite(dec)) {
    return res.status(400).json({ ok: false, error: 'Valid ra and dec are required' })
  }

  // Dedicated single-object call gives Gaia TAP up to 15s (or Hobby limit) without ALeRCE/SIMBAD overhead
  const gaia = await queryGaiaOnly(ra, dec, 15000, simbadMatches)
  return res.status(200).json({ ok: true, gaia })
}
