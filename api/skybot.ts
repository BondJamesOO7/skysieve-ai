import { querySkybot } from './_lib/crossmatch.js'

export const config = { maxDuration: 30 }

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ ok: false, error: 'Use GET or POST' })
  const ra = Number(req.method === 'POST' ? req.body?.ra : req.query?.ra)
  const dec = Number(req.method === 'POST' ? req.body?.dec : req.query?.dec)
  const epochIso = String((req.method === 'POST' ? req.body?.epochIso : req.query?.epoch) || new Date().toISOString())
  if (!Number.isFinite(ra) || !Number.isFinite(dec)) return res.status(400).json({ ok: false, error: 'Valid ra and dec required' })
  const skybot = await querySkybot(ra, dec, epochIso, 8500, 1)
  return res.status(200).json({ ok: true, skybot })
}
