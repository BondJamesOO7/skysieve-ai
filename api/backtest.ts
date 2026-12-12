import { runBatchCrossMatch } from './_lib/crossmatch.js'
import { evaluateSkepticRules } from './_lib/skeptic.js'
import type {
  BacktestClass,
  BacktestEvaluatedObject,
  BacktestVariantEval,
  BenchmarkSeedItem,
  LightCurvePoint,
  MotionTelemetry,
  SimbadTypeMatchStatus,
  SkyCandidate,
} from './_lib/types.js'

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
  candid?: number | string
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

function classifySimbadOtype(
  simbadStatus: SkyCandidate['crossMatch']['simbad']['status'],
  otype: string | null,
  expectedClass: BacktestClass,
): SimbadTypeMatchStatus {
  if (simbadStatus === 'not_applicable') return 'not_applicable'
  if (simbadStatus === 'not_run') return 'not_run'
  if (simbadStatus === 'no_match' || !otype) return 'no_match'

  if (expectedClass === 'AGN') {
    return /^(AGN|QSO|Sy|Sey|BLL|Bla|LIN|EmG|G$|Gi|IG)/i.test(otype) ? 'type_match' : 'other_match'
  }
  if (expectedClass === 'CV_STAR') {
    return /^(CV|No|DN|V\*|\*|EB|RR|LP|WD|AM|DQ|UG)/i.test(otype) ? 'type_match' : 'other_match'
  }
  if (expectedClass === 'SN') {
    return /^SN/i.test(otype) ? 'type_match' : 'other_match'
  }
  return 'other_match'
}

async function fetchTextTimeout(url: string, timeoutMs = 4500): Promise<string | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'SkySieve-AI/0.5-Backtest' },
    })
    if (!res.ok) return null
    return await res.text()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function fetchJsonTimeout<T>(url: string, timeoutMs = 3200): Promise<{ ok: boolean; status: number | null; data: T | null }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'SkySieve-AI/0.5-Backtest' },
    })
    if (!res.ok) return { ok: false, status: res.status, data: null }
    return { ok: true, status: res.status, data: (await res.json()) as T }
  } catch {
    return { ok: false, status: null, data: null }
  } finally {
    clearTimeout(timer)
  }
}

async function buildSeedCohort(perClass: number): Promise<BenchmarkSeedItem[]> {
  const target = Math.min(100, Math.max(5, perClass))
  const [btsCsv, agnRes, cvRes, bogusRes, astRes] = await Promise.all([
    fetchTextTimeout('https://sites.astro.caltech.edu/ztf/bts/explorer.php?format=csv', 5000),
    fetchJsonTimeout<{ items?: ALeRCEObjectRow[] }>(
      `https://api.alerce.online/ztf/v1/objects/?classifier=lc_classifier&class=AGN&ndet=20&page=1&page_size=${target}`,
      4500,
    ),
    fetchJsonTimeout<{ items?: ALeRCEObjectRow[] }>(
      `https://api.alerce.online/ztf/v1/objects/?classifier=lc_classifier&class=CV%2FNova&ndet=20&page=1&page_size=${target}`,
      4500,
    ),
    fetchJsonTimeout<{ items?: ALeRCEObjectRow[] }>(
      `https://api.alerce.online/ztf/v1/objects/?classifier=stamp_classifier&class=bogus&order_by=lastmjd&order_mode=DESC&page=1&page_size=${target}`,
      4500,
    ),
    fetchJsonTimeout<{ items?: ALeRCEObjectRow[] }>(
      `https://api.alerce.online/ztf/v1/objects/?classifier=stamp_classifier&class=asteroid&order_by=lastmjd&order_mode=DESC&page=1&page_size=${target}`,
      4500,
    ),
  ])

  const out: BenchmarkSeedItem[] = []
  const seen = new Set<string>()

  if (btsCsv) {
    const lines = btsCsv.split('\n')
    let snCount = 0
    for (let i = 1; i < lines.length && snCount < target; i++) {
      const cols = lines[i].split(',')
      if (cols.length < 11) continue
      const oid = cols[0]?.trim()
      const iauId = cols[1]?.trim() || null
      const snType = cols[10]?.trim() || ''
      if (!oid || !oid.startsWith('ZTF') || seen.has(oid)) continue
      if (/^SN/i.test(snType)) {
        seen.add(oid)
        out.push({
          oid,
          expectedClass: 'SN',
          labelText: snType,
          labelSource: 'TNS / ZTF BTS Spectroscopic',
          iauId,
        })
        snCount += 1
      }
    }
  }

  const pushAlerce = (
    rows: ALeRCEObjectRow[] | undefined,
    expectedClass: BacktestClass,
    labelText: string,
    labelSource: BenchmarkSeedItem['labelSource'],
  ) => {
    let count = 0
    for (const r of rows ?? []) {
      if (count >= target) break
      const oid = String(r.oid || '').trim()
      if (!oid || seen.has(oid)) continue
      seen.add(oid)
      out.push({ oid, expectedClass, labelText, labelSource, iauId: null })
      count += 1
    }
  }

  pushAlerce(agnRes.data?.items, 'AGN', 'AGN', 'ALeRCE lc_classifier (classifier label, not ground truth)')
  pushAlerce(cvRes.data?.items, 'CV_STAR', 'CV/Nova', 'ALeRCE lc_classifier (classifier label, not ground truth)')
  pushAlerce(bogusRes.data?.items, 'BOGUS_ARTIFACT', 'Bogus Artifact', 'ALeRCE stamp_classifier (classifier label, not ground truth)')
  pushAlerce(astRes.data?.items, 'ASTEROID', 'Asteroid', 'ALeRCE stamp_classifier (classifier label, not ground truth)')

  return out
}

function buildVariantCandidate(
  seed: BenchmarkSeedItem,
  allSortedDet: ALeRCEDetectionRow[],
  subsetDet: ALeRCEDetectionRow[],
  variant: 'first_alert' | 'first_3_days',
  crossMatch: SkyCandidate['crossMatch'],
  firstRa: number,
  firstDec: number,
  firstEpochIso: string,
): BacktestVariantEval {
  const lightCurve: LightCurvePoint[] = subsetDet.slice(-30).map((d) => ({
    mjd: Number(d.mjd!.toFixed(5)),
    magpsf: Number(d.magpsf!.toFixed(3)),
    sigmapsf: typeof d.sigmapsf === 'number' ? Number(d.sigmapsf.toFixed(3)) : null,
    band: fidToBand(d.fid),
    rb: typeof d.rb === 'number' ? Number(d.rb.toFixed(3)) : null,
    drb: typeof d.drb === 'number' ? Number(d.drb.toFixed(3)) : null,
    isdiffpos: typeof d.isdiffpos === 'number' ? d.isdiffpos : null,
  }))

  const firstDet = allSortedDet[0]
  const latestInWindow = subsetDet[subsetDet.length - 1]
  const latestPt = lightCurve[lightCurve.length - 1] ?? null
  const rbValues = subsetDet.map((d) => d.rb).filter((v): v is number => typeof v === 'number')
  const drbValues = subsetDet.map((d) => d.drb).filter((v): v is number => typeof v === 'number')
  const diffFlags = subsetDet.map((d) => d.isdiffpos).filter((v): v is number => typeof v === 'number')
  const posDiffFraction =
    diffFlags.length > 0 ? Number((diffFlags.filter((v) => v === 1).length / diffFlags.length).toFixed(3)) : null
  const scatter = computeScatterArcsec(subsetDet)

  const rawSsDist = toFiniteNumber(latestInWindow?.ssdistnr)
  const ssDistArcsec = rawSsDist !== null && rawSsDist >= 0 ? Number(rawSsDist.toFixed(2)) : null
  const ssName =
    latestInWindow?.ssnamenr && latestInWindow.ssnamenr !== 'null' ? String(latestInWindow.ssnamenr).trim() : null
  const rawSsMag = toFiniteNumber(latestInWindow?.ssmagnr)
  const ssMag = rawSsMag !== null && rawSsMag > 0 && rawSsMag < 40 ? Number(rawSsMag.toFixed(2)) : null

  const motion: MotionTelemetry = {
    available: true,
    basis: 'ztf_detection_scatter',
    posRateArcsecMin: 0,
    paDeg: null,
    dRaArcsecMin: 0,
    dDecArcsecMin: 0,
    note: `Truncated archival backtest (${variant}: ${subsetDet.length} of ${allSortedDet.length} dets).`,
  }

  const ztfMetrics: SkyCandidate['ztfMetrics'] = {
    rfClass: seed.labelText,
    rfProb: null,
    medianRb: median(rbValues) !== null ? Number(median(rbValues)!.toFixed(3)) : null,
    medianDrb: median(drbValues) !== null ? Number(median(drbValues)!.toFixed(3)) : null,
    positiveDiffFraction: posDiffFraction,
    astrometricScatterArcsec: scatter,
    detectionsFetched: true,
    ssDistArcsec,
    ssName,
    ssMag,
  }

  const evidence: SkyCandidate['evidence'] = {
    apiSummaryUrl: `https://api.alerce.online/ztf/v1/objects/${encodeURIComponent(seed.oid)}`,
    apiEphemerisUrl: null,
    detectionsApiUrl: `https://api.alerce.online/ztf/v1/objects/${encodeURIComponent(seed.oid)}/detections`,
    probabilitiesApiUrl: `https://api.alerce.online/ztf/v1/objects/${encodeURIComponent(seed.oid)}/probabilities`,
    explorerUrl: `https://alerce.online/object/${encodeURIComponent(seed.oid)}`,
  }

  const skeptic = evaluateSkepticRules({
    id: seed.oid,
    iauId: seed.iauId,
    archive: 'ZTF / ALeRCE',
    detections: subsetDet.length,
    apparentMagnitude: latestPt ? latestPt.magpsf : null,
    apparentMagnitudeBand: latestPt ? latestPt.band : null,
    scoutMetrics: null,
    ztfMetrics,
    crossMatch,
    evidence,
  })

  const candidate: SkyCandidate = {
    id: seed.oid,
    archive: 'ZTF / ALeRCE',
    classification: seed.labelText,
    ra: firstRa,
    dec: firstDec,
    apparentMagnitude: latestPt ? latestPt.magpsf : null,
    apparentMagnitudeBand: latestPt ? latestPt.band : null,
    absoluteMagnitudeH: null,
    detections: subsetDet.length,
    lastSeenUtc: firstEpochIso.replace('T', ' ').slice(0, 16) + ' UTC',
    scoutMetrics: null,
    ztfMetrics,
    lightCurve,
    motion,
    crossMatch,
    skeptic,
    evidence,
  }

  const rbRule = skeptic.rules.find((r) => r.id === 'real_bogus_score')
  const catRule = skeptic.rules.find((r) => r.id === 'catalog_coincidence')
  const ssoRule = skeptic.rules.find((r) => r.id === 'solar_system_match')
  const magRule = skeptic.rules.find((r) => r.id === 'magnitude_plausibility')

  const triagedAsTransientCandidate =
    rbRule?.status === 'PASS' &&
    catRule?.status !== 'FLAG' &&
    ssoRule?.status !== 'FLAG' &&
    magRule?.status === 'PASS'

  const simbadOtype = crossMatch.simbad.matches[0]?.otype ?? null
  const simbadTypeMatch = classifySimbadOtype(crossMatch.simbad.status, simbadOtype, seed.expectedClass)

  return {
    variant,
    truncatedDetections: subsetDet.length,
    totalDetectionsAvailable: allSortedDet.length,
    t0Mjd: typeof firstDet.mjd === 'number' ? Number(firstDet.mjd.toFixed(5)) : null,
    t0Candid: firstDet.candid ? String(firstDet.candid) : null,
    rbFieldUsed: skeptic.rbFieldUsed,
    rbThresholdUsed: skeptic.rbThresholdUsed,
    triagedAsTransientCandidate,
    simbadTypeMatch,
    simbadMatchedOtype: simbadOtype,
    candidate,
  }
}

export default async function handler(req: any, res: any) {
  if (req.method === 'GET' && String(req?.query?.action || '') === 'seed') {
    const perClass = Number(req?.query?.per_class || 100)
    const items = await buildSeedCohort(Number.isFinite(perClass) ? perClass : 100)
    return res.status(200).json({
      ok: true,
      generatedAtUtc: new Date().toISOString(),
      total: items.length,
      items,
    })
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Use POST with { items: BenchmarkSeedItem[] } or GET ?action=seed' })
  }

  try {
    const items = (Array.isArray(req.body?.items) ? req.body.items : []) as BenchmarkSeedItem[]
    const slice = items.slice(0, 2)
    if (slice.length === 0) {
      return res.status(400).json({ ok: false, error: 'No benchmark items provided' })
    }

    const skipped: Array<{ oid: string; reason: string }> = []
    const detPayloads = await Promise.all(
      slice.map(async (seed) => {
        const detUrl = `https://api.alerce.online/ztf/v1/objects/${encodeURIComponent(seed.oid)}/detections`
        const resDet = await fetchJsonTimeout<unknown>(detUrl, 3400)
        if (!resDet.ok) {
          skipped.push({ oid: seed.oid, reason: resDet.status ? `ALeRCE HTTP ${resDet.status}` : 'ALeRCE timeout (>3.4s)' })
          return null
        }
        const sorted = Array.isArray(resDet.data)
          ? (resDet.data as ALeRCEDetectionRow[])
              .filter((d) => typeof d.mjd === 'number' && typeof d.magpsf === 'number' && typeof d.ra === 'number' && typeof d.dec === 'number')
              .sort((a, b) => a.mjd! - b.mjd!)
          : []
        if (sorted.length === 0) {
          skipped.push({ oid: seed.oid, reason: '0 valid detections with mjd/magpsf/ra/dec' })
          return null
        }
        const first = sorted[0]
        const firstEpochIso = new Date((first.mjd! - 40587) * 86400 * 1000).toISOString().slice(0, 19) + 'Z'
        return {
          seed,
          sorted,
          firstAlertCandid: first.candid ? String(first.candid) : null,
          firstRa: Number(first.ra!.toFixed(5)),
          firstDec: Number(first.dec!.toFixed(5)),
          firstEpochIso,
        }
      }),
    )

    const valid = detPayloads.filter((x): x is NonNullable<typeof x> => x !== null)
    // Skip Gaia inside /api/backtest batch; client calls dedicated /api/gaia (15-20s) per object
    const crossMatchMap =
      valid.length > 0
        ? await runBatchCrossMatch(
            valid.map((v) => ({ id: v.seed.oid, ra: v.firstRa, dec: v.firstDec, epochIso: v.firstEpochIso })),
            { maxBudgetMs: 4200, concurrency: 2, spacingMs: 30, timeoutMs: 3800, skipGaia: true },
          )
        : new Map()

    const evaluated: BacktestEvaluatedObject[] = valid.map((v) => {
      const crossMatch = crossMatchMap.get(v.seed.oid)!
      const t0 = v.sorted[0].mjd!
      const detFirstAlert = [v.sorted[0]]
      const detFirst3Days = v.sorted.filter((d) => d.mjd! <= t0 + 3.0)

      return {
        seed: v.seed,
        firstAlertCandid: v.firstAlertCandid,
        firstAlertIso: v.firstEpochIso,
        firstAlert: buildVariantCandidate(
          v.seed,
          v.sorted,
          detFirstAlert,
          'first_alert',
          crossMatch,
          v.firstRa,
          v.firstDec,
          v.firstEpochIso,
        ),
        first3Days: buildVariantCandidate(
          v.seed,
          v.sorted,
          detFirst3Days,
          'first_3_days',
          crossMatch,
          v.firstRa,
          v.firstDec,
          v.firstEpochIso,
        ),
      }
    })

    return res.status(200).json({
      ok: true,
      evaluatedAtUtc: new Date().toISOString(),
      evaluated,
      skipped,
    })
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Backtest batch failed',
    })
  }
}
