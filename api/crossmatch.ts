import { runSingleCrossMatch } from './_lib/crossmatch.js'
import { evaluateSkepticRules } from './_lib/skeptic.js'
import type { SkyCandidate } from './_lib/types.js'

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' })
  }

  const candidate = req.method === 'POST' ? (req.body?.candidate as SkyCandidate | undefined) : undefined
  const ra = candidate ? candidate.ra : Number(req?.query?.ra)
  const dec = candidate ? candidate.dec : Number(req?.query?.dec)

  if (!Number.isFinite(ra) || !Number.isFinite(dec)) {
    return res.status(400).json({ ok: false, error: 'Valid numeric ra and dec are required' })
  }

  const crossMatch = await runSingleCrossMatch(ra, dec, true)

  const skeptic = candidate
    ? evaluateSkepticRules({
        id: candidate.id,
        archive: candidate.archive,
        detections: candidate.detections,
        scoutMetrics: candidate.scoutMetrics,
        ztfMetrics: candidate.ztfMetrics,
        crossMatch,
        evidence: candidate.evidence,
      })
    : null

  return res.status(200).json({
    ok: true,
    crossMatch,
    skeptic,
  })
}
