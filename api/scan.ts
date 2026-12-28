import { makeNotApplicableCrossMatch, makeSkippedCrossMatch, runBatchCrossMatch } from './_lib/crossmatch.js'
import { evaluateSkepticRules } from './_lib/skeptic.js'
import type {
  CrossMatchBundle,
  LightCurvePoint,
  MotionTelemetry,
  ScanResponse,
  SkyCandidate,
} from './_lib/types.js'

export const config = {
  maxDuration: 60,
}

// Time budget of the live sweep (the function may run up to maxDuration = 60 s).
const SWEEP_TOTAL_MS = 55000
const CROSSMATCH_ITEM_WORST_CASE_MS = 16000
const CROSSMATCH_TIMEOUT_MS = 14000
const CROSSMATCH_GAIA_TIMEOUT_MS = 15000
const CROSSMATCH_SKYBOT_TIMEOUT_MS = 10000
const CROSSMATCH_TOP_N = 10

const DETAIL_CACHE_TTL_MS = 10 * 60 * 1000
const scoutEphemerisCache = new Map<string, { expiresAt: number; data: ScoutEphFetchResult }>()
const alerceDetectionsCache = new Map<string, { expiresAt: number; data: ALeRCEDetectionRow[] | null }>()

interface ScoutEphMedian {
  ra: number
  dec: number
  dra: number | null
  ddec: number | null
  rate: number | null
  pa: number | null
  vmag: number | null
  elong: number | null
  moon: number | null
}

interface ScoutEphFetchResult {
  median: ScoutEphMedian | null
  statusNote: string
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

function parseRaDegrees(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Number(raw.toFixed(5))
  const str = String(raw ?? '').trim()
  if (!str) return 0
  if (str.includes(':')) {
    const [h = '0', m = '0', s = '0'] = str.split(':')
    const hours = Number(h) + Number(m) / 60 + Number(s) / 3600
    return Number.isFinite(hours) ? Number((((hours * 15) % 360 + 360) % 360).toFixed(5)) : 0
  }
  const num = Number(str)
  return Number.isFinite(num) ? Number(num.toFixed(5)) : 0
}

function parseDecDegrees(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Number(raw.toFixed(5))
  const str = String(raw ?? '').trim()
  if (!str) return 0
  if (str.includes(':')) {
    const sign = str.startsWith('-') ? -1 : 1
    const clean = str.replace(/^[+-]/, '')
    const [d = '0', m = '0', s = '0'] = clean.split(':')
    const val = sign * (Math.abs(Number(d)) + Number(m) / 60 + Number(s) / 3600)
    return Number.isFinite(val) ? Number(val.toFixed(5)) : 0
  }
  const num = Number(str)
  return Number.isFinite(num) ? Number(num.toFixed(5)) : 0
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

async function fetchJsonTimeout<T>(url: string, timeoutMs = 3000): Promise<T | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'SkySieve-AI/0.5' },
    })
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function fetchScoutEphemeris(tdes: string): Promise<ScoutEphFetchResult> {
  const cached = scoutEphemerisCache.get(tdes)
  if (cached && cached.expiresAt > Date.now()) return cached.data

  const url = `https://ssd-api.jpl.nasa.gov/scout.api?tdes=${encodeURIComponent(tdes)}&eph-start=now&n-orbits=200`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5500)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'SkySieve-AI/0.5' },
    })
    if (!res.ok) return { median: null, statusNote: `Mode E HTTP ${res.status}` }
    const json = (await res.json()) as {
      error?: string
      eph?: Array<{
        median?: {
          ra?: string | number
          dec?: string | number
          dra?: string | number
          ddec?: string | number
          rate?: string | number
          pa?: string | number
          vmag?: string | number
          elong?: string | number
          moon?: string | number
        }
      }>
    }
    if (json.error) return { median: null, statusNote: `Mode E error: ${json.error}` }
    const med = json?.eph?.[0]?.median
    if (!med) return { median: null, statusNote: 'Mode E returned no eph[0].median' }

    const parsed: ScoutEphMedian = {
      ra: parseRaDegrees(med.ra),
      dec: parseDecDegrees(med.dec),
      dra: toFiniteNumber(med.dra),
      ddec: toFiniteNumber(med.ddec),
      rate: toFiniteNumber(med.rate),
      pa: toFiniteNumber(med.pa),
      vmag: toFiniteNumber(med.vmag),
      elong: toFiniteNumber(med.elong),
      moon: toFiniteNumber(med.moon),
    }
    const result: ScoutEphFetchResult = { median: parsed, statusNote: 'ok' }
    scoutEphemerisCache.set(tdes, { expiresAt: Date.now() + DETAIL_CACHE_TTL_MS, data: result })
    return result
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError'
    return { median: null, statusNote: isAbort ? 'Mode E request timed out (>5.5s)' : 'Mode E network error' }
  } finally {
    clearTimeout(timer)
  }
}

async function fetchAlerceDetections(oid: string): Promise<ALeRCEDetectionRow[] | null> {
  const cached = alerceDetectionsCache.get(oid)
  if (cached && cached.expiresAt > Date.now()) return cached.data

  const url = `https://api.alerce.online/ztf/v1/objects/${encodeURIComponent(oid)}/detections`
  const json = await fetchJsonTimeout<unknown>(url, 2600)
  if (!Array.isArray(json)) {
    alerceDetectionsCache.set(oid, { expiresAt: Date.now() + 2 * 60 * 1000, data: null })
    return null
  }
  const rows = json as ALeRCEDetectionRow[]
  alerceDetectionsCache.set(oid, { expiresAt: Date.now() + DETAIL_CACHE_TTL_MS, data: rows })
  return rows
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

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T, idx: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let cursor = 0
  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++
      out[idx] = await fn(items[idx], idx)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, () => worker()))
  return out
}

async function fetchNasaNeoScout(limit = 5): Promise<Omit<SkyCandidate, 'crossMatch' | 'skeptic'>[]> {
  const summaryUrl = 'https://ssd-api.jpl.nasa.gov/scout.api'
  const json = await fetchJsonTimeout<{
    data?: Array<{
      objectName?: string
      ra?: string | number
      dec?: string | number
      Vmag?: string | number
      H?: string | number
      nObs?: string | number
      arc?: string | number
      rmsN?: string | number
      rate?: string | number
      lastRun?: string
      neoScore?: string | number
      phaScore?: string | number
      unc?: string | number
      uncP1?: string | number
      elong?: string | number
    }>
  }>(summaryUrl, 3000)

  if (!Array.isArray(json?.data)) throw new Error('NASA JPL Scout did not answer')
  const rows = json.data.slice(0, limit)
  if (rows.length === 0) return []

  return mapWithConcurrency(rows, 3, async (row, idx) => {
    const name = String(row.objectName || 'NEOCP-UNKNOWN')
    const ephRes =
      idx < 3
        ? await fetchScoutEphemeris(name)
        : { median: null, statusNote: 'Mode E skipped in batch (top 3 prioritized)' }
    const eph = ephRes.median

    const ra = eph ? eph.ra : parseRaDegrees(row.ra)
    const dec = eph ? eph.dec : parseDecDegrees(row.dec)
    const vmag = eph?.vmag ?? toFiniteNumber(row.Vmag)
    const absH = toFiniteNumber(row.H)
    const nObs = toFiniteNumber(row.nObs) ?? 0
    const arcHours = toFiniteNumber(row.arc)
    const rmsNArcsec = toFiniteNumber(row.rmsN)
    const neoScore = toFiniteNumber(row.neoScore)
    const phaScore = toFiniteNumber(row.phaScore)
    const uncArcmin = toFiniteNumber(row.unc)
    const uncP1Arcmin = toFiniteNumber(row.uncP1)
    const summaryRate = toFiniteNumber(row.rate)
    const solarElongDeg = eph?.elong ?? toFiniteNumber(row.elong)
    const lunarSepDeg = eph?.moon ?? null

    let motion: MotionTelemetry
    if (eph && eph.dra !== null && eph.ddec !== null) {
      motion = {
        available: true,
        basis: 'jpl_scout_ephemeris_median',
        posRateArcsecMin: eph.rate ?? Number(Math.hypot(eph.dra, eph.ddec).toFixed(2)),
        paDeg: eph.pa,
        dRaArcsecMin: eph.dra,
        dDecArcsecMin: eph.ddec,
        note: `Linear extrapolation from JPL Scout Mode E instantaneous velocity: dRA=${eph.dra}"/min (includes cos(Dec)), dDec=${eph.ddec}"/min, PA=${eph.pa ?? 'n/a'}°`,
      }
    } else if (summaryRate !== null) {
      motion = {
        available: false,
        basis: 'jpl_scout_rate_only',
        posRateArcsecMin: summaryRate,
        paDeg: null,
        dRaArcsecMin: null,
        dDecArcsecMin: null,
        note: `Scout summary rate ${summaryRate}"/min available (${ephRes.statusNote}); +12h direction cannot be inferred without Mode E dRA/dDec.`,
      }
    } else {
      motion = {
        available: false,
        basis: 'unavailable',
        posRateArcsecMin: null,
        paDeg: null,
        dRaArcsecMin: null,
        dDecArcsecMin: null,
        note: `No velocity vector available from Scout (${ephRes.statusNote}).`,
      }
    }

    return {
      id: name,
      archive: 'NASA JPL Scout',
      classification: (phaScore ?? 0) >= 20 ? 'NEOCP · PHA CANDIDATE' : 'NEOCP TRACKLET (UNCONFIRMED)',
      ra,
      dec,
      apparentMagnitude: vmag !== null ? Number(vmag.toFixed(2)) : null,
      apparentMagnitudeBand: vmag !== null ? 'V' : null,
      absoluteMagnitudeH: absH !== null ? Number(absH.toFixed(2)) : null,
      detections: nObs,
      lastSeenUtc: row.lastRun ? `${row.lastRun} UTC` : new Date().toISOString().slice(0, 19) + ' UTC',
      scoutMetrics: {
        arcHours,
        rmsNArcsec,
        neoScore,
        phaScore,
        uncArcmin,
        uncP1Arcmin,
        solarElongDeg,
        lunarSepDeg,
      },
      ztfMetrics: null,
      lightCurve: [],
      motion,
      evidence: {
        apiSummaryUrl: summaryUrl,
        apiEphemerisUrl: `https://ssd-api.jpl.nasa.gov/scout.api?tdes=${encodeURIComponent(name)}&eph-start=now&n-orbits=200`,
        detectionsApiUrl: null,
        probabilitiesApiUrl: null,
        explorerUrl: `https://cneos.jpl.nasa.gov/scout/#/object/${encodeURIComponent(name)}`,
      },
    }
  })
}

async function fetchZtfMultiRegionAlerts(): Promise<{
  candidates: Omit<SkyCandidate, 'crossMatch' | 'skeptic'>[]
  regionsActive: number
}> {
  const nowMjd = Date.now() / 86400000 + 40587
  const recentWindowMjd = Math.floor(nowMjd - 14)

  // Query 4 distinct sky regions (10 deg cones) + 1 recent-discovery window (last 14 days)
  const regionQueries = [
    `https://api.alerce.online/ztf/v1/objects/?ra=45&dec=20&radius=36000&order_by=lastmjd&order_mode=DESC&page_size=4`,
    `https://api.alerce.online/ztf/v1/objects/?ra=135&dec=35&radius=36000&order_by=lastmjd&order_mode=DESC&page_size=4`,
    `https://api.alerce.online/ztf/v1/objects/?ra=225&dec=15&radius=36000&order_by=lastmjd&order_mode=DESC&page_size=4`,
    `https://api.alerce.online/ztf/v1/objects/?ra=315&dec=-10&radius=36000&order_by=lastmjd&order_mode=DESC&page_size=4`,
    `https://api.alerce.online/ztf/v1/objects/?firstmjd=${recentWindowMjd}&order_by=lastmjd&order_mode=DESC&page_size=5`,
  ]

  const responses = await Promise.all(
    regionQueries.map(async (url) => {
      const json = await fetchJsonTimeout<{ items?: ALeRCEObjectRow[] }>(url, 2600)
      const answered = Array.isArray(json?.items)
      const items = Array.isArray(json?.items)
        ? json.items.filter((i) => i?.oid && typeof i.meanra === 'number' && typeof i.meandec === 'number')
        : []
      return { url, items, answered }
    }),
  )

  if (!responses.some((r) => r.answered)) throw new Error('ZTF / ALeRCE did not answer')
  const regionsActive = responses.filter((r) => r.items.length > 0).length
  const seenOids = new Set<string>()
  const picked: Array<{ item: ALeRCEObjectRow; sourceUrl: string }> = []

  // Round-robin across sky regions/windows so no single field dominates
  for (let round = 0; round < 3 && picked.length < 8; round++) {
    for (const r of responses) {
      if (picked.length >= 8) break
      const row = r.items[round]
      if (!row?.oid) continue
      const oid = String(row.oid)
      if (seenOids.has(oid)) continue
      seenOids.add(oid)
      picked.push({ item: row, sourceUrl: r.url })
    }
  }

  const candidates = await mapWithConcurrency(picked, 4, async ({ item, sourceUrl }) => {
    const oid = String(item.oid)
    const ra = Number(item.meanra!.toFixed(5))
    const dec = Number(item.meandec!.toFixed(5))
    const ndet = Number(item.ndet ?? 0)
    const rfClass = item.classrf ? String(item.classrf).toUpperCase() : null
    const rfProb = typeof item.pclassrf === 'number' ? Number(item.pclassrf.toFixed(3)) : null
    const mjd = typeof item.lastmjd === 'number' ? item.lastmjd : null
    const isoDate =
      mjd !== null
        ? new Date((mjd - 40587) * 86400 * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
        : 'Unknown epoch'

    const detRows = await fetchAlerceDetections(oid)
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
      diffFlags.length > 0 ? Number((diffFlags.filter((v) => v === 1).length / diffFlags.length).toFixed(3)) : null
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
      note:
        scatter !== null
          ? `Stationary sky transient alert (multi-epoch RMS scatter ${scatter}" across ${sortedDet.length} ZTF detections); +12h position equals current RA/Dec.`
          : 'Stationary ZTF alert coordinates; +12h position equals current RA/Dec.',
    }

    return {
      id: oid,
      archive: 'ZTF / ALeRCE' as const,
      classification: rfClass ?? 'UNCLASSIFIED ZTF ALERT',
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
        apiSummaryUrl: sourceUrl,
        apiEphemerisUrl: null,
        detectionsApiUrl: `https://api.alerce.online/ztf/v1/objects/${encodeURIComponent(oid)}/detections`,
        probabilitiesApiUrl: `https://api.alerce.online/ztf/v1/objects/${encodeURIComponent(oid)}/probabilities`,
        explorerUrl: `https://alerce.online/object/${encodeURIComponent(oid)}`,
      },
    }
  })

  return { candidates, regionsActive }
}

function computeSkySpread(candidates: SkyCandidate[], regionsQueried: number) {
  if (candidates.length === 0) return { regionsQueried, raSpanDeg: 0, decSpanDeg: 0 }
  const ras = candidates.map((c) => c.ra)
  const decs = candidates.map((c) => c.dec)
  const raSpanDeg = Number((Math.max(...ras) - Math.min(...ras)).toFixed(1))
  const decSpanDeg = Number((Math.max(...decs) - Math.min(...decs)).toFixed(1))
  return { regionsQueried, raSpanDeg, decSpanDeg }
}

/**
 * Every ZTF alert of the sweep with what each catalog answered, so an empty result can be told apart from a
 * catalog that did not answer. follow_up is "yes" only when all three were asked and none matched: not a discovery.
 */
function toFollowUpCsv(scan: ScanResponse): string {
  const rows = scan.candidates
    .filter((c) => c.archive === 'ZTF / ALeRCE')
    .map((c) => {
      const catalogs = [c.crossMatch.simbad, c.crossMatch.gaia, c.crossMatch.skybot]
      const answers = catalogs.map((q) => q.status)
      // A catalog that was not consulted says why, for example "not_run:timeout".
      const shown = catalogs.map((q) => (q.reason ? `${q.status}:${q.reason.replace(/[^\w-]/g, '_')}` : q.status))
      // "pending": nothing matched so far, but some catalog still has to answer.
      const followUp = answers.includes('match') ? 'no' : answers.every((status) => status === 'no_match') ? 'yes' : 'pending'
      return [scan.scannedAt, c.id, c.ra, c.dec, c.apparentMagnitude ?? '', c.detections, c.skeptic.heuristicScore, ...shown, followUp, c.evidence.explorerUrl].join(',')
    })
  return ['scanned_at,object,ra_deg,dec_deg,magnitude,detections,score,simbad,gaia,skybot,follow_up,url', ...rows].join('\n') + '\n'
}

export default async function handler(req: any, res: any) {
  try {
    const sweepStartedAt = Date.now()
    const mode = String(req?.query?.mode || 'all')
    // A source that fails is reported, never shown as "nothing found".
    const sourceWarnings: string[] = []
    const orWarn = <T,>(source: Promise<T>, empty: T): Promise<T> =>
      source.catch((err: unknown) => {
        sourceWarnings.push(err instanceof Error ? err.message : 'A source did not answer')
        return empty
      })
    const noZtf = { candidates: [], regionsActive: 0 }
    const [nasaRaw, ztfPack] = await Promise.all([
      mode === 'ztf' ? Promise.resolve([]) : orWarn(fetchNasaNeoScout(5), []),
      mode === 'nasa' ? Promise.resolve(noZtf) : orWarn(fetchZtfMultiRegionAlerts(), noZtf),
    ])
    if (sourceWarnings.length === (mode === 'all' ? 2 : 1)) {
      return res.status(502).json({ ok: false, error: sourceWarnings.join('; ') })
    }

    const toEpochIso = (lastSeenUtc: string) => lastSeenUtc.replace(' UTC', ':00Z').replace(' ', 'T')

    // 1) Rank ZTF candidates with the Skeptic rules BEFORE any catalog query (cross-match marked "pending"),
    //    so the limited time budget is spent on the most promising candidates first.
    const rankedZtf = ztfPack.candidates
      .map((c) => {
        const provisional = evaluateSkepticRules({
          id: c.id,
          archive: c.archive,
          detections: c.detections,
          apparentMagnitude: c.apparentMagnitude,
          apparentMagnitudeBand: c.apparentMagnitudeBand,
          scoutMetrics: c.scoutMetrics,
          ztfMetrics: c.ztfMetrics,
          crossMatch: makeSkippedCrossMatch(c.ra, c.dec, toEpochIso(c.lastSeenUtc), 'pending_priority_ranking'),
          evidence: c.evidence,
        })
        return { c, score: provisional.heuristicScore }
      })
      .sort((a, b) => b.score - a.score)

    // 2) Cross-match only the top N, within a time budget derived from what is left of the function limit.
    const elapsedMs = Date.now() - sweepStartedAt
    const batchBudgetMs = Math.max(5000, Math.min(20000, SWEEP_TOTAL_MS - elapsedMs - CROSSMATCH_ITEM_WORST_CASE_MS))
    const topZtf = rankedZtf.slice(0, CROSSMATCH_TOP_N)
    const ztfCrossMatchMap: Map<string, CrossMatchBundle> =
      topZtf.length > 0
        ? await runBatchCrossMatch(
            topZtf.map(({ c }) => ({ id: c.id, ra: c.ra, dec: c.dec, epochIso: toEpochIso(c.lastSeenUtc) })),
            { maxBudgetMs: batchBudgetMs, concurrency: 4, spacingMs: 60, timeoutMs: CROSSMATCH_TIMEOUT_MS, gaiaTimeoutMs: CROSSMATCH_GAIA_TIMEOUT_MS, skybotTimeoutMs: CROSSMATCH_SKYBOT_TIMEOUT_MS },
          )
        : new Map<string, CrossMatchBundle>()

    // 3) The rest is reported honestly as "not run" (it can still be checked one by one with "Run Now").
    for (const { c } of rankedZtf.slice(CROSSMATCH_TOP_N)) {
      ztfCrossMatchMap.set(c.id, makeSkippedCrossMatch(c.ra, c.dec, toEpochIso(c.lastSeenUtc), `outside_top_${CROSSMATCH_TOP_N}_by_priority`))
    }

    const rawCombined = [...nasaRaw, ...ztfPack.candidates]
    const candidates: SkyCandidate[] = rawCombined
      .map((item) => {
        const crossMatch =
          item.archive === 'NASA JPL Scout'
            ? makeNotApplicableCrossMatch(item.ra, item.dec, new Date().toISOString())
            : ztfCrossMatchMap.get(item.id)!
        const skeptic = evaluateSkepticRules({
          id: item.id,
          archive: item.archive,
          detections: item.detections,
          apparentMagnitude: item.apparentMagnitude,
          apparentMagnitudeBand: item.apparentMagnitudeBand,
          scoutMetrics: item.scoutMetrics,
          ztfMetrics: item.ztfMetrics,
          crossMatch,
          evidence: item.evidence,
        })
        return {
          ...item,
          crossMatch,
          skeptic,
        }
      })
      .sort((a, b) => b.skeptic.heuristicScore - a.skeptic.heuristicScore)

    const ztfCandidates = candidates.filter((c) => c.archive === 'ZTF / ALeRCE')
    const crossMatchRanCount = ztfCandidates.filter(
      (c) =>
        c.crossMatch.simbad.status === 'match' ||
        c.crossMatch.simbad.status === 'no_match' ||
        c.crossMatch.gaia.status === 'match' ||
        c.crossMatch.gaia.status === 'no_match' ||
        c.crossMatch.skybot.status === 'match' ||
        c.crossMatch.skybot.status === 'no_match',
    ).length
    const crossMatchUnavailableCount = ztfCandidates.length - crossMatchRanCount
    const noCatalogMatchZtfCount = ztfCandidates.filter(
      (c) =>
        c.crossMatch.simbad.status === 'no_match' &&
        c.crossMatch.gaia.status === 'no_match' &&
        c.crossMatch.skybot.status !== 'match',
    ).length

    const payload: ScanResponse = {
      ok: true,
      scannedAt: new Date().toISOString(),
      archivesQueried: [
        'NASA JPL CNEOS Scout API (Mode S + Mode E)',
        'ZTF / ALeRCE v1 Multi-Region (4 cones + 14d window)',
        'SIMBAD (IDIA TAP / Harvard CfA, 3.0" cone)',
        'Gaia DR3 TAP (NOIRLab / ESA / VizieR, 3.0" cone)',
        'IMCCE SkyBoT (30.0" SSO cone)',
      ],
      batchStats: {
        objectsScanned: candidates.length,
        highPriorityHeuristic: candidates.filter((c) => c.skeptic.priority === 'HIGH').length,
        noCatalogMatchZtfCount,
        crossMatchRanCount,
        crossMatchUnavailableCount,
        longLivedVariableCount: ztfCandidates.filter((c) => c.skeptic.isLongLivedVariable).length,
        skySpread: computeSkySpread(candidates, ztfPack.regionsActive),
        measuredTokensInSweep: 0,
        measuredCostInSweepUsd: 0,
      },
      candidates,
    }

    if (req?.query?.format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8')
      res.setHeader('Content-Disposition', 'attachment; filename="skysieve-follow-up.csv"')
      return res.status(200).send(toFollowUpCsv(payload))
    }
    return res.status(200).json({ ...payload, sourceWarnings })
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Unexpected scan error',
    })
  }
}
