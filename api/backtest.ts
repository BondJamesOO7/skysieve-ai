import { runBatchCrossMatch } from './_lib/crossmatch.js'
import { evaluateSkepticRules } from './_lib/skeptic.js'
import type { LightCurvePoint, MotionTelemetry, SkyCandidate } from './_lib/types.js'

export const config = {
  maxDuration: 30,
}

interface ALeRCEObjectRow {
  oid?: string
  meanra?: number
  meandec?: number
  ndet?: number
  classrf?: string
  pclassrf?: number
  lastmjd?: number
}

interface ALeRCEDetectionRow {
  mjd?: number
  fid?: number
  magpsf?: number
  sigmapsf?: number
  rb?: number
  drb?: number
  ra?: number
  dec?: number
  isdiffpos?: number
  ssdistnr?: number | null
  ssmagnr?: number | null
  ssnamenr?: string | null
}

export interface BacktestItem {
  groundTruthGroup: 'SNIa (Transient)' | 'AGN (Known Extragalactic)' | 'CV/Nova (Known Star)' | 'Asteroid (Solar System)'
  candidate: SkyCandidate
}

const ARCHIVAL_COHORTS: Array<{
  label: BacktestItem['groundTruthGroup']
  url: string
}> = [
  {
    label: 'SNIa (Transient)',
    url: 'https://api.alerce.online/ztf/v1/objects/?classifier=lc_classifier&class=SNIa&page=1&page_size=10&order_by=ndet&order_mode=DESC',
  },
  {
    label: 'AGN (Known Extragalactic)',
    url: 'https://api.alerce.online/ztf/v1/objects/?classifier=lc_classifier&class=AGN&page=1&page_size=10&order_by=ndet&order_mode=DESC',
  },
  {
    label: 'CV/Nova (Known Star)',
    url: 'https://api.alerce.online/ztf/v1/objects/?classifier=lc_classifier&class=CV%2FNova&page=1&page_size=10&order_by=ndet&order_mode=DESC',
  },
  {
    label: 'Asteroid (Solar System)',
    url: 'https://api.alerce.online/ztf/v1/objects/?classifier=stamp_classifier&class=asteroid&page=1&page_size=10',
  },
]

function toFiniteNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

function fidToBand(fid: unknown): 'g' | 'r' | 'i' | 'unknown' {
  if (fid === 1) return 'g'
  if (fid === 2) return 'r'
  if (fid === 3) return 'i'
  return 'unknown'
}

function computeScatterArcsec(rows: ALeRCEDetectionRow[]): number | null {
  const pts = rows.filter((r) => typeof r.ra === 'number' && typeof r.dec === 'number')
  if (pts.length < 2) return null
  const meanRa = pts.reduce((s, p) => s + p.ra!, 0) / pts.length
  const meanDec = pts.reduce((s, p) => s + p.dec!, 0) / pts.length
  const cosDec = Math.cos((meanDec * Math.PI) / 180)
  const sq = pts.map((p) => {
    const dRaArcsec = (p.ra! - meanRa) * cosDec * 3600
    const dDecArcsec = (p.dec! - meanDec) * 3600
    return dRaArcsec ** 2 + dDecArcsec ** 2
  })
  const rms = Math.sqrt(sq.reduce((a, b) => a + b, 0) / pts.length)
  return Number(rms.toFixed(3))
}

async function fetchJsonTimeout<T>(url: string, timeoutMs = 6500, retries = 1): Promise<T | null> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'SkySieve-AI/0.3-Backtest' },
      })
      if (res.ok) return (await res.json()) as T
    } catch {
      // Retry once if timeout/transient
    } finally {
      clearTimeout(timer)
    }
  }
  return null
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let cursor = 0
  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++
      out[idx] = await fn(items[idx])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, () => worker()))
  return out
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' })
  }

  try {
    const cohortLists = await Promise.all(
      ARCHIVAL_COHORTS.map(async (c) => {
        const json = await fetchJsonTimeout<{ items?: ALeRCEObjectRow[] }>(c.url, 6500, 1)
        const items = Array.isArray(json?.items)
          ? json.items.filter((i) => i?.oid && typeof i.meanra === 'number' && typeof i.meandec === 'number')
          : []
        return { label: c.label, listUrl: c.url, items }
      }),
    )

    const seenOids = new Set<string>()
    const flat: Array<{ group: BacktestItem['groundTruthGroup']; listUrl: string; item: ALeRCEObjectRow }> = []
    for (const cohort of cohortLists) {
      let picked = 0
      for (const item of cohort.items) {
        const oid = String(item.oid)
        if (seenOids.has(oid)) continue
        seenOids.add(oid)
        flat.push({ group: cohort.label, listUrl: cohort.listUrl, item })
        picked += 1
        if (picked >= 3) break
      }
    }

    const enriched = await mapWithConcurrency(flat, 6, async ({ group, listUrl, item }) => {
      const oid = String(item.oid)
      const ra = Number(item.meanra!.toFixed(5))
      const dec = Number(item.meandec!.toFixed(5))
      const ndet = Number(item.ndet ?? 0)
      const rfClass = item.classrf ? String(item.classrf).toUpperCase() : null
      const rfProb = typeof item.pclassrf === 'number' ? Number(item.pclassrf.toFixed(3)) : null
      const mjd = typeof item.lastmjd === 'number' ? item.lastmjd : null
      const epochIso =
        mjd !== null
          ? new Date((mjd - 40587) * 86400 * 1000).toISOString().slice(0, 19) + 'Z'
          : new Date().toISOString().slice(0, 19) + 'Z'
      const isoDate = epochIso.replace('T', ' ').slice(0, 16) + ' UTC'

      const detUrl = `https://api.alerce.online/ztf/v1/objects/${encodeURIComponent(oid)}/detections`
      const detJson = await fetchJsonTimeout<unknown>(detUrl, 3500, 0)
      const detRows = Array.isArray(detJson) ? (detJson as ALeRCEDetectionRow[]) : null
      const detectionsFetched = detRows !== null
      const sortedDet = (detRows ?? [])
        .filter((d) => typeof d.mjd === 'number' && typeof d.magpsf === 'number')
        .sort((a, b) => a.mjd! - b.mjd!)

      const lightCurve: LightCurvePoint[] = sortedDet.slice(-30).map((d) => ({
        mjd: Number(d.mjd!.toFixed(5)),
        magpsf: Number(d.magpsf!.toFixed(3)),
        sigmapsf: typeof d.sigmapsf === 'number' ? Number(d.sigmapsf.toFixed(3)) : null,
        band: fidToBand(d.fid),
        rb: typeof d.rb === 'number' ? Number(d.rb.toFixed(3)) : null,
        drb: typeof d.drb === 'number' ? Number(d.drb.toFixed(3)) : null,
        isdiffpos: typeof d.isdiffpos === 'number' ? d.isdiffpos : null,
      }))

      const latestRow = (detRows ?? []).sort((a, b) => (b.mjd ?? 0) - (a.mjd ?? 0))[0]
      const latestPt = lightCurve[lightCurve.length - 1] ?? null
      const rbValues = (detRows ?? []).map((d) => d.rb).filter((v): v is number => typeof v === 'number')
      const drbValues = (detRows ?? []).map((d) => d.drb).filter((v): v is number => typeof v === 'number')
      const diffFlags = (detRows ?? []).map((d) => d.isdiffpos).filter((v): v is number => typeof v === 'number')
      const posDiffFraction =
        diffFlags.length > 0
          ? Number((diffFlags.filter((v) => v === 1).length / diffFlags.length).toFixed(3))
          : null
      const scatter = detRows ? computeScatterArcsec(detRows) : null

      const rawSsDist = toFiniteNumber(latestRow?.ssdistnr)
      const ssDistArcsec = rawSsDist !== null && rawSsDist >= 0 ? Number(rawSsDist.toFixed(2)) : null
      const ssName =
        latestRow?.ssnamenr && latestRow.ssnamenr !== 'null' ? String(latestRow.ssnamenr).trim() : null
      const rawSsMag = toFiniteNumber(latestRow?.ssmagnr)
      const ssMag = rawSsMag !== null && rawSsMag > 0 && rawSsMag < 40 ? Number(rawSsMag.toFixed(2)) : null

      const motion: MotionTelemetry = {
        available: true,
        basis: 'ztf_detection_scatter',
        posRateArcsecMin: 0,
        paDeg: null,
        dRaArcsecMin: 0,
        dDecArcsecMin: 0,
        note: 'Archival ZTF object coordinates.',
      }

      return {
        group,
        epochIso,
        base: {
          id: oid,
          archive: 'ZTF / ALeRCE' as const,
          classification: rfClass ?? group.toUpperCase(),
          ra,
          dec,
          apparentMagnitude: latestPt ? latestPt.magpsf : null,
          apparentMagnitudeBand: latestPt ? latestPt.band : null,
          absoluteMagnitudeH: null,
          detections: ndet,
          lastSeenUtc: isoDate,
          scoutMetrics: null,
          ztfMetrics: {
            rfClass,
            rfProb,
            medianRb: median(rbValues) !== null ? Number(median(rbValues)!.toFixed(3)) : null,
            medianDrb: median(drbValues) !== null ? Number(median(drbValues)!.toFixed(3)) : null,
            positiveDiffFraction: posDiffFraction,
            astrometricScatterArcsec: scatter,
            detectionsFetched,
            ssDistArcsec,
            ssName,
            ssMag,
          },
          lightCurve,
          motion,
          evidence: {
            apiSummaryUrl: listUrl,
            apiEphemerisUrl: null,
            detectionsApiUrl: detUrl,
            probabilitiesApiUrl: `https://api.alerce.online/ztf/v1/objects/${encodeURIComponent(oid)}/probabilities`,
            explorerUrl: `https://alerce.online/object/${encodeURIComponent(oid)}`,
          },
        },
      }
    })

    const crossMatchMap = await runBatchCrossMatch(
      enriched.map((e) => ({ id: e.base.id, ra: e.base.ra, dec: e.base.dec, epochIso: e.epochIso })),
      { maxBudgetMs: 16500, concurrency: 2, spacingMs: 100 },
    )

    const items: BacktestItem[] = enriched.map((e) => {
      const crossMatch = crossMatchMap.get(e.base.id)!
      const skeptic = evaluateSkepticRules({
        id: e.base.id,
        archive: e.base.archive,
        detections: e.base.detections,
        apparentMagnitude: e.base.apparentMagnitude,
        apparentMagnitudeBand: e.base.apparentMagnitudeBand,
        scoutMetrics: e.base.scoutMetrics,
        ztfMetrics: e.base.ztfMetrics,
        crossMatch,
        evidence: e.base.evidence,
      })
      return {
        groundTruthGroup: e.group,
        candidate: {
          ...e.base,
          crossMatch,
          skeptic,
        },
      }
    })

    const knownStarOrAgn = items.filter(
      (i) => i.groundTruthGroup === 'AGN (Known Extragalactic)' || i.groundTruthGroup === 'CV/Nova (Known Star)',
    )
    const knownMatchedInSimbadOrGaia = knownStarOrAgn.filter(
      (i) => i.candidate.crossMatch.simbad.status === 'match' || i.candidate.crossMatch.gaia.status === 'match',
    ).length
    const sneItems = items.filter((i) => i.groundTruthGroup === 'SNIa (Transient)')
    const snePassedRbAndDet = sneItems.filter((i) => {
      const detRule = i.candidate.skeptic.rules.find((r) => r.id === 'detection_count')
      const rbRule = i.candidate.skeptic.rules.find((r) => r.id === 'real_bogus_score')
      return detRule?.status === 'PASS' && rbRule?.status === 'PASS'
    }).length
    const asteroidItems = items.filter((i) => i.groundTruthGroup === 'Asteroid (Solar System)')
    const asteroidFlaggedOrSso = asteroidItems.filter((i) => {
      const ssoRule = i.candidate.skeptic.rules.find((r) => r.id === 'solar_system_match')
      const detRule = i.candidate.skeptic.rules.find((r) => r.id === 'detection_count')
      return ssoRule?.status === 'FLAG' || detRule?.status === 'FLAG'
    }).length

    return res.status(200).json({
      ok: true,
      testedAtUtc: new Date().toISOString(),
      cohortsQueried: ARCHIVAL_COHORTS,
      summary: {
        totalObjects: items.length,
        snePassedRbAndDet,
        sneTotal: sneItems.length,
        knownMatchedInSimbadOrGaia,
        knownStarOrAgnTotal: knownStarOrAgn.length,
        asteroidFlaggedOrSso,
        asteroidTotal: asteroidItems.length,
      },
      items,
    })
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Backtest failed',
    })
  }
}
