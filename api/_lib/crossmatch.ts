import type { CatalogQueryResult, CrossMatchBundle, GaiaMatch, SimbadMatch } from './types'

const RADIUS_ARCSEC = 3
const RADIUS_DEG = RADIUS_ARCSEC / 3600
const CACHE_TTL_MS = 30 * 60 * 1000
const REQUEST_TIMEOUT_MS = 4500

interface CacheEntry {
  expiresAt: number
  bundle: CrossMatchBundle
}

const crossMatchCache = new Map<string, CacheEntry>()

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
  const queryUrl = `https://simbad.cds.unistra.fr/simbad/sim-tap/sync?request=doQuery&lang=adql&format=json&query=${encodeURIComponent(adql)}`
  const coordSign = dec >= 0 ? '%2B' : ''
  const browserUrl = `https://simbad.cds.unistra.fr/simbad/sim-coo?Coord=${raStr}+${coordSign}${decStr}&Radius=${RADIUS_ARCSEC}&Radius.unit=arcsec`
  return { queryUrl, browserUrl }
}

export function buildGaiaUrls(ra: number, dec: number) {
  const raStr = ra.toFixed(6)
  const decStr = dec.toFixed(6)
  const radStr = RADIUS_DEG.toFixed(9)
  const adql = `SELECT TOP 5 source_id, ra, dec, phot_g_mean_mag, parallax, pmra, pmdec FROM gaiadr3.gaia_source WHERE 1 = CONTAINS(POINT(ra, dec), CIRCLE(${raStr}, ${decStr}, ${radStr}))`
  const queryUrl = `https://gea.esac.esa.int/tap-server/tap/sync?REQUEST=doQuery&LANG=ADQL&FORMAT=json&QUERY=${encodeURIComponent(adql)}`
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

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'SkySieve-AI/0.2 (astronomical-triage-verification)',
        Accept: 'application/json',
      },
    })
  } finally {
    clearTimeout(timer)
  }
}

async function querySimbad(ra: number, dec: number): Promise<CatalogQueryResult<SimbadMatch>> {
  const { queryUrl, browserUrl } = buildSimbadUrls(ra, dec)
  const nowUtc = new Date().toISOString()
  try {
    const res = await fetchWithTimeout(queryUrl, REQUEST_TIMEOUT_MS)
    if (res.status === 429 || res.status === 503) {
      return {
        catalog: 'SIMBAD',
        status: 'not_run',
        reason: `rate_limited_http_${res.status}`,
        radiusArcsec: RADIUS_ARCSEC,
        queryUrl,
        browserUrl,
        queriedAtUtc: nowUtc,
        matchCount: 0,
        matches: [],
        rawSummary: `HTTP ${res.status} from SIMBAD TAP`,
      }
    }
    if (!res.ok) {
      return {
        catalog: 'SIMBAD',
        status: 'not_run',
        reason: `http_${res.status}`,
        radiusArcsec: RADIUS_ARCSEC,
        queryUrl,
        browserUrl,
        queriedAtUtc: nowUtc,
        matchCount: 0,
        matches: [],
        rawSummary: `HTTP ${res.status} error`,
      }
    }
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
      queryUrl,
      browserUrl,
      queriedAtUtc: nowUtc,
      matchCount: matches.length,
      matches,
      rawSummary:
        matches.length > 0
          ? matches.map((m) => `${m.mainId} [${m.otype}] (${m.sepArcsec}")`).join('; ')
          : '0 rows returned within 3.0"',
    }
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError'
    return {
      catalog: 'SIMBAD',
      status: 'not_run',
      reason: isAbort ? 'timeout' : 'network_error',
      radiusArcsec: RADIUS_ARCSEC,
      queryUrl,
      browserUrl,
      queriedAtUtc: nowUtc,
      matchCount: 0,
      matches: [],
      rawSummary: isAbort ? 'Request timed out' : 'Network/parse error',
    }
  }
}

async function queryGaia(ra: number, dec: number): Promise<CatalogQueryResult<GaiaMatch>> {
  const { queryUrl, browserUrl } = buildGaiaUrls(ra, dec)
  const nowUtc = new Date().toISOString()
  try {
    const res = await fetchWithTimeout(queryUrl, REQUEST_TIMEOUT_MS)
    if (res.status === 429 || res.status === 503) {
      return {
        catalog: 'Gaia DR3',
        status: 'not_run',
        reason: `rate_limited_http_${res.status}`,
        radiusArcsec: RADIUS_ARCSEC,
        queryUrl,
        browserUrl,
        queriedAtUtc: nowUtc,
        matchCount: 0,
        matches: [],
        rawSummary: `HTTP ${res.status} from Gaia TAP`,
      }
    }
    if (!res.ok) {
      return {
        catalog: 'Gaia DR3',
        status: 'not_run',
        reason: `http_${res.status}`,
        radiusArcsec: RADIUS_ARCSEC,
        queryUrl,
        browserUrl,
        queriedAtUtc: nowUtc,
        matchCount: 0,
        matches: [],
        rawSummary: `HTTP ${res.status} error`,
      }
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
    return {
      catalog: 'Gaia DR3',
      status: 'not_run',
      reason: isAbort ? 'timeout' : 'network_error',
      radiusArcsec: RADIUS_ARCSEC,
      queryUrl,
      browserUrl,
      queriedAtUtc: nowUtc,
      matchCount: 0,
      matches: [],
      rawSummary: isAbort ? 'Request timed out' : 'Network/parse error',
    }
  }
}

export function makeSkippedCrossMatch(ra: number, dec: number, reason: string): CrossMatchBundle {
  const simbadUrls = buildSimbadUrls(ra, dec)
  const gaiaUrls = buildGaiaUrls(ra, dec)
  return {
    simbad: {
      catalog: 'SIMBAD',
      status: 'not_run',
      reason,
      radiusArcsec: RADIUS_ARCSEC,
      queryUrl: simbadUrls.queryUrl,
      browserUrl: simbadUrls.browserUrl,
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

  const [simbad, gaia] = await Promise.all([querySimbad(ra, dec), queryGaia(ra, dec)])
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
  const maxBudgetMs = options.maxBudgetMs ?? 5200
  const concurrency = options.concurrency ?? 2
  const spacingMs = options.spacingMs ?? 160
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
      const gaiaUrls = buildGaiaUrls(item.ra, item.dec)

      const [simbad, gaia] = await Promise.all([
        simbadRateLimited
          ? Promise.resolve<CatalogQueryResult<SimbadMatch>>({
              catalog: 'SIMBAD',
              status: 'not_run',
              reason: 'skipped_after_rate_limit',
              radiusArcsec: RADIUS_ARCSEC,
              queryUrl: simbadUrls.queryUrl,
              browserUrl: simbadUrls.browserUrl,
              queriedAtUtc: null,
              matchCount: 0,
              matches: [],
              rawSummary: 'Not run (rate limit backoff)',
            })
          : querySimbad(item.ra, item.dec),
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
          : queryGaia(item.ra, item.dec),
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
