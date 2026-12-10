import type { CatalogQueryResult, CrossMatchBundle, GaiaMatch, SimbadMatch } from './types.js'

const RADIUS_ARCSEC = 3
const RADIUS_DEG = RADIUS_ARCSEC / 3600
const CACHE_TTL_MS = 30 * 60 * 1000
const BATCH_TIMEOUT_MS = 4000
const SINGLE_TIMEOUT_MS = 11000

interface CacheEntry {
  expiresAt: number
  bundle: CrossMatchBundle
}

const crossMatchCache = new Map<string, CacheEntry>()

const GAIA_MIRRORS = [
  'https://gea.esac.esa.int/tap-server/tap/sync',
  'https://gaia.ari.uni-heidelberg.de/tap/sync',
] as const

function haversineArcsec(ra1Deg: number, dec1Deg: number, ra2Deg: number, dec2Deg: number): number {
  const toRad = Math.PI / 180
  const ra1 = ra1Deg * toRad
  const dec1 = dec1Deg * toRad
  const ra2 = ra2Deg * toRad
  const dec2 = dec2Deg * toRad
  const dRa = ra2 - ra1
  const dDec = dec2 - dec1
  const a =
    Math.sin(dDec / 2) ** 2 +
    Math.cos(dec1) * Math.cos(dec2) * Math.sin(dRa / 2) ** 2
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)))
  return Number(((c * 180) / Math.PI * 3600).toFixed(3))
}

export function buildSimbadUrls(ra: number, dec: number) {
  const raStr = ra.toFixed(6)
  const decStr = dec.toFixed(6)
  const radStr = RADIUS_DEG.toFixed(9)
  const adql = `SELECT TOP 5 main_id, ra, dec, otype FROM basic WHERE CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', ${raStr}, ${decStr}, ${radStr})) = 1`
  const idiaTapUrl = `https://simbad.idia.ac.za/simbad/sim-tap/sync?request=doQuery&lang=adql&format=json&query=${encodeURIComponent(adql)}`
  const coordSign = dec >= 0 ? '%2B' : ''
  const harvardWebUrl = `https://simbad.cfa.harvard.edu/simbad/sim-coo?Coord=${raStr}+${coordSign}${decStr}&Radius=${RADIUS_ARCSEC}&Radius.unit=arcsec`
  const harvardAsciiUrl = `${harvardWebUrl}&output.format=ASCII`
  return { idiaTapUrl, harvardWebUrl, harvardAsciiUrl }
}

export function buildGaiaUrls(ra: number, dec: number, mirrorIdx = 0) {
  const endpoint = GAIA_MIRRORS[mirrorIdx] ?? GAIA_MIRRORS[0]
  const raStr = ra.toFixed(6)
  const decStr = dec.toFixed(6)
  const radStr = RADIUS_DEG.toFixed(9)
  const adql = `SELECT TOP 5 source_id, ra, dec, phot_g_mean_mag, parallax, pmra, pmdec FROM gaiadr3.gaia_source WHERE 1 = CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', ${raStr}, ${decStr}, ${radStr}))`
  const queryUrl = `${endpoint}?REQUEST=doQuery&LANG=ADQL&FORMAT=json&QUERY=${encodeURIComponent(adql)}`
  return { queryUrl, browserUrl: queryUrl }
}

interface TapJsonPayload {
  metadata?: Array<{ name?: string }>
  data?: Array<Array<unknown>>
}

function parseTapRows(payload: TapJsonPayload): Array<Record<string, unknown>> {
  const cols = Array.isArray(payload.metadata) ? payload.metadata.map((m) => String(m?.name ?? '')) : []
  const rows = Array.isArray(payload.data) ? payload.data : []
  return rows.map((row) => {
    const rec: Record<string, unknown> = {}
    cols.forEach((col, i) => {
      rec[col] = row[i]
    })
    return rec
  })
}

async function fetchTapGet(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'SkySieve-AI/0.2',
      },
    })
  } finally {
    clearTimeout(timer)
  }
}

function parseHarvardSimbadAscii(text: string, ra: number, dec: number): { ok: boolean; matches: SimbadMatch[] } {
  const trimmed = text.trim()
  if (!trimmed) return { ok: false, matches: [] }
  if (trimmed.includes('No astronomical object found')) {
    return { ok: true, matches: [] }
  }

  const matches: SimbadMatch[] = []
  // Single-object format: "Object <id>  ---  <otype>  ---  Coordinates..."
  const singleMatch = trimmed.match(/^Object\s+(.+?)\s+---\s+(.+?)\s+---/m)
  if (singleMatch) {
    matches.push({
      mainId: singleMatch[1].trim(),
      otype: singleMatch[2].trim(),
      ra,
      dec,
      sepArcsec: 0,
    })
    return { ok: true, matches }
  }

  // Multi-object pipe-separated ASCII table
  const lines = trimmed.split('\n').map((l) => l.trim())
  for (const line of lines) {
    if (!line || line.startsWith('#') || line.startsWith('---') || line.startsWith('Number of') || line.startsWith('C.D.S.') || line.startsWith('!')) continue
    if (line.includes('|')) {
      const cols = line.split('|').map((c) => c.trim())
      // Typical columns: # | dist(asec) | identifier | typ | ...
      if (cols.length >= 4 && /^\d+$/.test(cols[0])) {
        const sep = Number(cols[1])
        matches.push({
          mainId: cols[2] || 'Unknown',
          otype: cols[3] || 'Unknown',
          ra,
          dec,
          sepArcsec: Number.isFinite(sep) ? Number(sep.toFixed(3)) : 0,
        })
      }
    }
  }

  if (matches.length > 0 || trimmed.includes('Number of objects : 0')) {
    return { ok: true, matches }
  }
  return { ok: false, matches: [] }
}

async function querySimbad(ra: number, dec: number, timeoutMs: number): Promise<CatalogQueryResult<SimbadMatch>> {
  const nowUtc = new Date().toISOString()
  const { idiaTapUrl, harvardWebUrl, harvardAsciiUrl } = buildSimbadUrls(ra, dec)
  let lastReason = 'network_error'
  let lastSummary = 'SIMBAD mirrors failed'

  // 1. Try IDIA South Africa official SIMBAD TAP (ADQL JSON via GET)
  try {
    const res = await fetchTapGet(idiaTapUrl, timeoutMs)
    if (res.ok) {
      const json = (await res.json()) as TapJsonPayload
      const parsed = parseTapRows(json)
      const matches: SimbadMatch[] = parsed
        .map((r) => {
          const mRa = Number(r.ra)
          const mDec = Number(r.dec)
          return {
            mainId: String(r.main_id ?? 'Unknown'),
            otype: String(r.otype ?? 'Unknown'),
            ra: Number.isFinite(mRa) ? mRa : ra,
            dec: Number.isFinite(mDec) ? mDec : dec,
            sepArcsec: Number.isFinite(mRa) && Number.isFinite(mDec) ? haversineArcsec(ra, dec, mRa, mDec) : 0,
          }
        })
        .sort((a, b) => a.sepArcsec - b.sepArcsec)

      return {
        catalog: 'SIMBAD',
        status: matches.length > 0 ? 'match' : 'no_match',
        radiusArcsec: RADIUS_ARCSEC,
        queryUrl: idiaTapUrl,
        browserUrl: harvardWebUrl,
        queriedAtUtc: nowUtc,
        matchCount: matches.length,
        matches,
        rawSummary:
          matches.length > 0
            ? matches.map((m) => `${m.mainId} [${m.otype}] (${m.sepArcsec}")`).join('; ')
            : '0 rows within 3.0" (IDIA TAP)',
      }
    }
    lastReason = res.status === 429 || res.status === 503 ? `rate_limited_http_${res.status}` : `http_${res.status}`
    lastSummary = `HTTP ${res.status} (IDIA TAP)`
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError'
    lastReason = isAbort ? 'timeout' : 'network_error'
    lastSummary = isAbort ? 'IDIA TAP timed out' : 'IDIA TAP network error'
  }

  // 2. Fallback to Harvard CfA SIMBAD cone search (fast US mirror)
  try {
    const res = await fetchTapGet(harvardAsciiUrl, timeoutMs)
    if (res.ok) {
      const text = await res.text()
      const parsed = parseHarvardSimbadAscii(text, ra, dec)
      if (parsed.ok) {
        return {
          catalog: 'SIMBAD',
          status: parsed.matches.length > 0 ? 'match' : 'no_match',
          radiusArcsec: RADIUS_ARCSEC,
          queryUrl: harvardAsciiUrl,
          browserUrl: harvardWebUrl,
          queriedAtUtc: nowUtc,
          matchCount: parsed.matches.length,
          matches: parsed.matches,
          rawSummary:
            parsed.matches.length > 0
              ? parsed.matches.map((m) => `${m.mainId} [${m.otype}] (${m.sepArcsec}")`).join('; ')
              : '0 objects within 3.0" (Harvard CfA)',
        }
      }
    }
    lastReason = `http_${res.status}`
    lastSummary = `HTTP ${res.status} (Harvard CfA)`
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError'
    lastReason = isAbort ? 'timeout' : 'network_error'
    lastSummary = isAbort ? 'Harvard CfA timed out' : 'Harvard CfA network error'
  }

  return {
    catalog: 'SIMBAD',
    status: 'not_run',
    reason: lastReason,
    radiusArcsec: RADIUS_ARCSEC,
    queryUrl: idiaTapUrl,
    browserUrl: harvardWebUrl,
    queriedAtUtc: nowUtc,
    matchCount: 0,
    matches: [],
    rawSummary: lastSummary,
  }
}

async function queryGaia(ra: number, dec: number, timeoutMs: number): Promise<CatalogQueryResult<GaiaMatch>> {
  const nowUtc = new Date().toISOString()
  let lastReason = 'network_error'
  let lastSummary = 'All Gaia DR3 mirrors failed'
  let lastUrls = buildGaiaUrls(ra, dec, 0)

  for (let i = 0; i < GAIA_MIRRORS.length; i++) {
    const { queryUrl, browserUrl } = buildGaiaUrls(ra, dec, i)
    lastUrls = { queryUrl, browserUrl }
    try {
      const res = await fetchTapGet(queryUrl, timeoutMs)
      if (res.status === 429 || res.status === 503) {
        lastReason = `rate_limited_http_${res.status}`
        lastSummary = `HTTP ${res.status} from Gaia mirror ${i + 1}`
        continue
      }
      if (!res.ok) {
        lastReason = `http_${res.status}`
        lastSummary = `HTTP ${res.status} from Gaia mirror ${i + 1}`
        continue
      }
      const json = (await res.json()) as TapJsonPayload
      const parsed = parseTapRows(json)
      const matches: GaiaMatch[] = parsed
        .map((r) => {
          const mRa = Number(r.ra)
          const mDec = Number(r.dec)
          const gMag = r.phot_g_mean_mag !== null && r.phot_g_mean_mag !== undefined ? Number(r.phot_g_mean_mag) : null
          const plx = r.parallax !== null && r.parallax !== undefined ? Number(r.parallax) : null
          const pmra = r.pmra !== null && r.pmra !== undefined ? Number(r.pmra) : null
          const pmdec = r.pmdec !== null && r.pmdec !== undefined ? Number(r.pmdec) : null
          return {
            sourceId: String(r.source_id ?? ''),
            ra: Number.isFinite(mRa) ? mRa : ra,
            dec: Number.isFinite(mDec) ? mDec : dec,
            photGMeanMag: gMag !== null && Number.isFinite(gMag) ? Number(gMag.toFixed(3)) : null,
            parallax: plx !== null && Number.isFinite(plx) ? Number(plx.toFixed(3)) : null,
            pmra: pmra !== null && Number.isFinite(pmra) ? Number(pmra.toFixed(3)) : null,
            pmdec: pmdec !== null && Number.isFinite(pmdec) ? Number(pmdec.toFixed(3)) : null,
            sepArcsec: Number.isFinite(mRa) && Number.isFinite(mDec) ? haversineArcsec(ra, dec, mRa, mDec) : 0,
          }
        })
        .sort((a, b) => a.sepArcsec - b.sepArcsec)

      return {
        catalog: 'Gaia DR3',
        status: matches.length > 0 ? 'match' : 'no_match',
        radiusArcsec: RADIUS_ARCSEC,
        queryUrl,
        browserUrl,
        queriedAtUtc: nowUtc,
        matchCount: matches.length,
        matches,
        rawSummary:
          matches.length > 0
            ? matches
                .map((m) => `Gaia DR3 ${m.sourceId}${m.photGMeanMag !== null ? ` (G=${m.photGMeanMag.toFixed(2)})` : ''} (${m.sepArcsec}")`)
                .join('; ')
            : '0 rows returned within 3.0"',
      }
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError'
      lastReason = isAbort ? 'timeout' : 'network_error'
      lastSummary = isAbort ? 'Request timed out' : 'Network/parse error'
    }
  }

  return {
    catalog: 'Gaia DR3',
    status: 'not_run',
    reason: lastReason,
    radiusArcsec: RADIUS_ARCSEC,
    queryUrl: lastUrls.queryUrl,
    browserUrl: lastUrls.browserUrl,
    queriedAtUtc: nowUtc,
    matchCount: 0,
    matches: [],
    rawSummary: lastSummary,
  }
}

export function makeSkippedCrossMatch(ra: number, dec: number, reason: string): CrossMatchBundle {
  const simbadUrls = buildSimbadUrls(ra, dec)
  const gaiaUrls = buildGaiaUrls(ra, dec, 0)
  return {
    simbad: {
      catalog: 'SIMBAD',
      status: 'not_run',
      reason,
      radiusArcsec: RADIUS_ARCSEC,
      queryUrl: simbadUrls.idiaTapUrl,
      browserUrl: simbadUrls.harvardWebUrl,
      queriedAtUtc: null,
      matchCount: 0,
      matches: [],
      rawSummary: `Not run (${reason})`,
    },
    gaia: {
      catalog: 'Gaia DR3',
      status: 'not_run',
      reason,
      radiusArcsec: RADIUS_ARCSEC,
      queryUrl: gaiaUrls.queryUrl,
      browserUrl: gaiaUrls.browserUrl,
      queriedAtUtc: null,
      matchCount: 0,
      matches: [],
      rawSummary: `Not run (${reason})`,
    },
  }
}

export async function runSingleCrossMatch(ra: number, dec: number, bypassCache = false): Promise<CrossMatchBundle> {
  const key = `${ra.toFixed(5)},${dec.toFixed(5)}`
  const cached = crossMatchCache.get(key)
  if (!bypassCache && cached && cached.expiresAt > Date.now()) {
    return cached.bundle
  }

  const [simbad, gaia] = await Promise.all([
    querySimbad(ra, dec, SINGLE_TIMEOUT_MS),
    queryGaia(ra, dec, SINGLE_TIMEOUT_MS),
  ])
  const bundle: CrossMatchBundle = { simbad, gaia }

  if (simbad.status !== 'not_run' || gaia.status !== 'not_run') {
    crossMatchCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, bundle })
  }
  return bundle
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function runBatchCrossMatch(
  coords: Array<{ id: string; ra: number; dec: number }>,
  options: { maxBudgetMs?: number; concurrency?: number; spacingMs?: number } = {},
): Promise<Map<string, CrossMatchBundle>> {
  const maxBudgetMs = options.maxBudgetMs ?? 6500
  const concurrency = options.concurrency ?? 3
  const spacingMs = options.spacingMs ?? 60
  const startTime = Date.now()
  const results = new Map<string, CrossMatchBundle>()
  let simbadRateLimited = false
  let gaiaRateLimited = false
  let index = 0

  async function worker() {
    while (index < coords.length) {
      const myIdx = index++
      const item = coords[myIdx]

      if (Date.now() - startTime > maxBudgetMs) {
        results.set(item.id, makeSkippedCrossMatch(item.ra, item.dec, 'batch_time_budget_exceeded'))
        continue
      }

      const key = `${item.ra.toFixed(5)},${item.dec.toFixed(5)}`
      const cached = crossMatchCache.get(key)
      if (cached && cached.expiresAt > Date.now()) {
        results.set(item.id, cached.bundle)
        continue
      }

      const simbadUrls = buildSimbadUrls(item.ra, item.dec)
      const gaiaUrls = buildGaiaUrls(item.ra, item.dec, 0)

      const [simbad, gaia] = await Promise.all([
        simbadRateLimited
          ? Promise.resolve<CatalogQueryResult<SimbadMatch>>({
              catalog: 'SIMBAD',
              status: 'not_run',
              reason: 'skipped_after_rate_limit',
              radiusArcsec: RADIUS_ARCSEC,
              queryUrl: simbadUrls.idiaTapUrl,
              browserUrl: simbadUrls.harvardWebUrl,
              queriedAtUtc: null,
              matchCount: 0,
              matches: [],
              rawSummary: 'Not run (rate limit backoff)',
            })
          : querySimbad(item.ra, item.dec, BATCH_TIMEOUT_MS),
        gaiaRateLimited
          ? Promise.resolve<CatalogQueryResult<GaiaMatch>>({
              catalog: 'Gaia DR3',
              status: 'not_run',
              reason: 'skipped_after_rate_limit',
              radiusArcsec: RADIUS_ARCSEC,
              queryUrl: gaiaUrls.queryUrl,
              browserUrl: gaiaUrls.browserUrl,
              queriedAtUtc: null,
              matchCount: 0,
              matches: [],
              rawSummary: 'Not run (rate limit backoff)',
            })
          : queryGaia(item.ra, item.dec, BATCH_TIMEOUT_MS),
      ])

      if (simbad.reason?.startsWith('rate_limited')) simbadRateLimited = true
      if (gaia.reason?.startsWith('rate_limited')) gaiaRateLimited = true

      const bundle: CrossMatchBundle = { simbad, gaia }
      if (simbad.status !== 'not_run' && gaia.status !== 'not_run') {
        crossMatchCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, bundle })
      }
      results.set(item.id, bundle)

      if (spacingMs > 0 && index < coords.length) {
        await sleep(spacingMs)
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, coords.length)) }, () => worker()))
  return results
}
