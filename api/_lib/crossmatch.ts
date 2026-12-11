import type {
  CatalogQueryResult,
  CrossMatchBundle,
  GaiaMatch,
  QueryAttemptLog,
  SimbadMatch,
  SkybotMatch,
} from './types.js'

const STAR_RADIUS_ARCSEC = 3
const STAR_RADIUS_DEG = STAR_RADIUS_ARCSEC / 3600
const SKYBOT_RADIUS_ARCSEC = 30
const CACHE_TTL_MS = 30 * 60 * 1000
const DEFAULT_BATCH_TIMEOUT_MS = 4500
const SINGLE_TIMEOUT_MS = 10000

const STANDARD_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (compatible; SkySieveAI/0.5; +https://skysieve-ai-five.vercel.app)',
  Accept: 'application/json, text/plain, text/html, */*',
}

interface CacheEntry {
  expiresAt: number
  bundle: CrossMatchBundle
}

const crossMatchCache = new Map<string, CacheEntry>()

const GAIA_MIRRORS = [
  {
    name: 'NOIRLab Data Lab',
    endpoint: 'https://datalab.noirlab.edu/tap/sync',
    table: 'gaia_dr3.gaia_source',
    mode: 'icrs' as const,
  },
  {
    name: 'ESA Gaia TAP',
    endpoint: 'https://gea.esac.esa.int/tap-server/tap/sync',
    table: 'gaiadr3.gaia_source',
    mode: 'plain' as const,
  },
  {
    name: 'CDS VizieR TAP (I/355/gaiadr3)',
    endpoint: 'https://tapvizier.cds.unistra.fr/TAPVizieR/tap/sync',
    table: '"I/355/gaiadr3"',
    mode: 'vizier' as const,
  },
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

function cleanSnippet(text: string, maxLen = 110): string {
  return text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen)
}

export function extractGaiaIdFromSimbad(matches: SimbadMatch[]): GaiaMatch[] {
  const out: GaiaMatch[] = []
  for (const m of matches) {
    const hit = m.mainId.match(/Gaia\s+E?DR3\s+(\d+)/i)
    if (hit && hit[1]) {
      out.push({
        sourceId: hit[1],
        ra: m.ra,
        dec: m.dec,
        photGMeanMag: null,
        parallax: null,
        pmra: null,
        pmdec: null,
        sepArcsec: m.sepArcsec,
      })
    }
  }
  return out
}

export function buildSimbadUrls(ra: number, dec: number) {
  const raStr = ra.toFixed(6)
  const decStr = dec.toFixed(6)
  const radStr = STAR_RADIUS_DEG.toFixed(9)
  const adql = `SELECT TOP 5 main_id, ra, dec, otype FROM basic WHERE CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', ${raStr}, ${decStr}, ${radStr})) = 1`
  const idiaTapUrl = `https://simbad.idia.ac.za/simbad/sim-tap/sync?request=doQuery&lang=adql&format=json&query=${encodeURIComponent(adql)}`
  const coordSign = dec >= 0 ? '%2B' : ''
  const harvardWebUrl = `https://simbad.cfa.harvard.edu/simbad/sim-coo?Coord=${raStr}+${coordSign}${decStr}&Radius=${STAR_RADIUS_ARCSEC}&Radius.unit=arcsec`
  const harvardAsciiUrl = `${harvardWebUrl}&output.format=ASCII`
  return { idiaTapUrl, harvardWebUrl, harvardAsciiUrl }
}

export function buildGaiaUrls(ra: number, dec: number, mirrorIdx = 0) {
  const mirror = GAIA_MIRRORS[mirrorIdx] ?? GAIA_MIRRORS[0]
  const raStr = ra.toFixed(6)
  const decStr = dec.toFixed(6)
  const radStr = STAR_RADIUS_DEG.toFixed(9)

  let adql = ''
  if (mirror.mode === 'vizier') {
    adql = `SELECT TOP 5 Source AS source_id, RAJ2000 AS ra, DEJ2000 AS dec, Gmag AS phot_g_mean_mag, Plx AS parallax, pmRA AS pmra, pmDE AS pmdec FROM "I/355/gaiadr3" WHERE 1 = CONTAINS(POINT('ICRS', RAJ2000, DEJ2000), CIRCLE('ICRS', ${raStr}, ${decStr}, ${radStr}))`
  } else if (mirror.mode === 'icrs') {
    adql = `SELECT TOP 5 source_id, ra, dec, phot_g_mean_mag, parallax, pmra, pmdec FROM ${mirror.table} WHERE 1 = CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', ${raStr}, ${decStr}, ${radStr}))`
  } else {
    adql = `SELECT TOP 5 source_id, ra, dec, phot_g_mean_mag, parallax, pmra, pmdec FROM ${mirror.table} WHERE 1 = CONTAINS(POINT(ra, dec), CIRCLE(${raStr}, ${decStr}, ${radStr}))`
  }
  const queryUrl = `${mirror.endpoint}?REQUEST=doQuery&LANG=ADQL&FORMAT=json&QUERY=${encodeURIComponent(adql)}`
  return { queryUrl, browserUrl: queryUrl }
}

export function buildSkybotUrl(ra: number, dec: number, epochIso: string): string {
  const cleanEpoch = epochIso.includes('T') ? epochIso.slice(0, 19) : new Date().toISOString().slice(0, 19)
  return `https://ssp.imcce.fr/webservices/skybot/api/conesearch.php?-ep=${encodeURIComponent(cleanEpoch)}&-ra=${ra.toFixed(5)}&-dec=${dec.toFixed(5)}&-rs=${SKYBOT_RADIUS_ARCSEC}&-mime=json&-from=SkySieveAI`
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
      headers: STANDARD_HEADERS,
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

  const lines = trimmed.split('\n').map((l) => l.trim())
  for (const line of lines) {
    if (!line || line.startsWith('#') || line.startsWith('---') || line.startsWith('Number of') || line.startsWith('C.D.S.') || line.startsWith('!')) continue
    if (line.includes('|')) {
      const cols = line.split('|').map((c) => c.trim())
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
  const attempts: QueryAttemptLog[] = []
  let lastReason = 'network_error'

  const endpoints = [
    { kind: 'idia' as const, url: idiaTapUrl },
    { kind: 'harvard' as const, url: harvardAsciiUrl },
  ]

  for (const ep of endpoints) {
    try {
      const res = await fetchWithTimeout(ep.url, timeoutMs)
      if (res.ok) {
        if (ep.kind === 'idia') {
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
          attempts.push({ url: ep.url, httpStatus: res.status, detail: `200 OK (${matches.length} rows)` })
          return {
            catalog: 'SIMBAD',
            status: matches.length > 0 ? 'match' : 'no_match',
            radiusArcsec: STAR_RADIUS_ARCSEC,
            queryUrl: ep.url,
            browserUrl: harvardWebUrl,
            queriedAtUtc: nowUtc,
            matchCount: matches.length,
            matches,
            rawSummary:
              matches.length > 0
                ? matches.map((m) => `${m.mainId} [${m.otype}] (${m.sepArcsec}")`).join('; ')
                : '0 rows within 3.0" (IDIA TAP)',
            attempts,
          }
        } else {
          const text = await res.text()
          const parsed = parseHarvardSimbadAscii(text, ra, dec)
          if (parsed.ok) {
            attempts.push({ url: ep.url, httpStatus: res.status, detail: `200 OK (${parsed.matches.length} objects)` })
            return {
              catalog: 'SIMBAD',
              status: parsed.matches.length > 0 ? 'match' : 'no_match',
              radiusArcsec: STAR_RADIUS_ARCSEC,
              queryUrl: ep.url,
              browserUrl: harvardWebUrl,
              queriedAtUtc: nowUtc,
              matchCount: parsed.matches.length,
              matches: parsed.matches,
              rawSummary:
                parsed.matches.length > 0
                  ? parsed.matches.map((m) => `${m.mainId} [${m.otype}] (${m.sepArcsec}")`).join('; ')
                  : '0 objects within 3.0" (Harvard CfA)',
              attempts,
            }
          }
          attempts.push({ url: ep.url, httpStatus: res.status, detail: `Unparsed body: ${cleanSnippet(text)}` })
          lastReason = 'parse_error'
          continue
        }
      }

      const body = await res.text().catch(() => '')
      const snip = cleanSnippet(body)
      lastReason = res.status === 429 || res.status === 503 ? `rate_limited_http_${res.status}` : `http_${res.status}`
      attempts.push({ url: ep.url, httpStatus: res.status, detail: `HTTP ${res.status}${snip ? `: ${snip}` : ''}` })
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError'
      lastReason = isAbort ? 'timeout' : 'network_error'
      attempts.push({ url: ep.url, httpStatus: null, detail: isAbort ? `Timeout (${timeoutMs}ms)` : 'Network error' })
    }
  }

  return {
    catalog: 'SIMBAD',
    status: 'not_run',
    reason: lastReason,
    radiusArcsec: STAR_RADIUS_ARCSEC,
    queryUrl: idiaTapUrl,
    browserUrl: harvardWebUrl,
    queriedAtUtc: nowUtc,
    matchCount: 0,
    matches: [],
    rawSummary: attempts.map((a) => a.detail).join(' | '),
    attempts,
  }
}

interface GaiaAttemptOutcome {
  ok: boolean
  reason?: string
  mirrorName: string
  queryUrl: string
  attempt: QueryAttemptLog
  matches: GaiaMatch[]
}

async function tryOneGaiaMirror(
  mirrorIdx: number,
  ra: number,
  dec: number,
  timeoutMs: number,
): Promise<GaiaAttemptOutcome> {
  const mirror = GAIA_MIRRORS[mirrorIdx]
  const { queryUrl } = buildGaiaUrls(ra, dec, mirrorIdx)
  try {
    const res = await fetchWithTimeout(queryUrl, timeoutMs)
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      const snip = cleanSnippet(body)
      const reason = res.status === 429 || res.status === 503 ? `rate_limited_http_${res.status}` : `http_${res.status}`
      return {
        ok: false,
        reason,
        mirrorName: mirror.name,
        queryUrl,
        attempt: { url: queryUrl, httpStatus: res.status, detail: `${mirror.name} HTTP ${res.status}${snip ? `: ${snip}` : ''}` },
        matches: [],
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
      ok: true,
      mirrorName: mirror.name,
      queryUrl,
      attempt: { url: queryUrl, httpStatus: res.status, detail: `${mirror.name} 200 OK (${matches.length} rows)` },
      matches,
    }
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError'
    return {
      ok: false,
      reason: isAbort ? 'timeout' : 'network_error',
      mirrorName: mirror.name,
      queryUrl,
      attempt: { url: queryUrl, httpStatus: null, detail: `${mirror.name} ${isAbort ? `Timeout (${timeoutMs}ms)` : 'Network error'}` },
      matches: [],
    }
  }
}

export async function queryGaiaOnly(
  ra: number,
  dec: number,
  timeoutMs: number,
  simbadMatches: SimbadMatch[] = [],
): Promise<CatalogQueryResult<GaiaMatch>> {
  const nowUtc = new Date().toISOString()

  const outcomes = await new Promise<GaiaAttemptOutcome[]>((resolve) => {
    const collected: GaiaAttemptOutcome[] = []
    let settled = false
    GAIA_MIRRORS.forEach((_, idx) => {
      void tryOneGaiaMirror(idx, ra, dec, timeoutMs).then((out) => {
        collected.push(out)
        if (!settled && out.ok) {
          settled = true
          resolve([out])
        } else if (!settled && collected.length === GAIA_MIRRORS.length) {
          settled = true
          resolve(collected)
        }
      })
    })
  })

  const winner = outcomes.find((o) => o.ok)
  if (winner) {
    return {
      catalog: 'Gaia DR3',
      status: winner.matches.length > 0 ? 'match' : 'no_match',
      radiusArcsec: STAR_RADIUS_ARCSEC,
      queryUrl: winner.queryUrl,
      browserUrl: winner.queryUrl,
      queriedAtUtc: nowUtc,
      matchCount: winner.matches.length,
      matches: winner.matches,
      rawSummary:
        winner.matches.length > 0
          ? winner.matches
              .map((m) => `Gaia DR3 ${m.sourceId}${m.photGMeanMag !== null ? ` (G=${m.photGMeanMag.toFixed(2)})` : ''} (${m.sepArcsec}")`)
              .join('; ')
          : `0 rows within 3.0" (${winner.mirrorName})`,
      attempts: outcomes.map((o) => o.attempt),
    }
  }

  // Fallback: reuse Gaia DR3 source ID directly when SIMBAD already returned it
  const simbadGaia = extractGaiaIdFromSimbad(simbadMatches)
  const fallbackUrl = buildGaiaUrls(ra, dec, 1).queryUrl
  if (simbadGaia.length > 0) {
    return {
      catalog: 'Gaia DR3',
      status: 'match',
      radiusArcsec: STAR_RADIUS_ARCSEC,
      queryUrl: fallbackUrl,
      browserUrl: fallbackUrl,
      queriedAtUtc: nowUtc,
      matchCount: simbadGaia.length,
      matches: simbadGaia,
      rawSummary: `${simbadGaia.map((m) => `Gaia DR3 ${m.sourceId} (${m.sepArcsec}")`).join('; ')} [reused from SIMBAD cross-id]`,
      attempts: outcomes.map((o) => o.attempt),
    }
  }

  return {
    catalog: 'Gaia DR3',
    status: 'not_run',
    reason: outcomes[0]?.reason || 'network_error',
    radiusArcsec: STAR_RADIUS_ARCSEC,
    queryUrl: fallbackUrl,
    browserUrl: fallbackUrl,
    queriedAtUtc: nowUtc,
    matchCount: 0,
    matches: [],
    rawSummary: outcomes.map((o) => o.attempt.detail).join(' | '),
    attempts: outcomes.map((o) => o.attempt),
  }
}

async function querySkybot(ra: number, dec: number, epochIso: string, timeoutMs: number): Promise<CatalogQueryResult<SkybotMatch>> {
  const nowUtc = new Date().toISOString()
  const queryUrl = buildSkybotUrl(ra, dec, epochIso)
  const attempts: QueryAttemptLog[] = []

  try {
    const res = await fetchWithTimeout(queryUrl, timeoutMs)
    if (res.status === 204) {
      attempts.push({ url: queryUrl, httpStatus: 204, detail: '204 No Content (0 SSO in cone)' })
      return {
        catalog: 'SkyBoT',
        status: 'no_match',
        radiusArcsec: SKYBOT_RADIUS_ARCSEC,
        queryUrl,
        browserUrl: queryUrl,
        queriedAtUtc: nowUtc,
        matchCount: 0,
        matches: [],
        rawSummary: `0 known Solar System objects in ${SKYBOT_RADIUS_ARCSEC}" cone (HTTP 204)`,
        attempts,
      }
    }

    const rawText = await res.text()
    if (!res.ok) {
      const detail = `HTTP ${res.status}${rawText ? `: ${cleanSnippet(rawText)}` : ''}`
      attempts.push({ url: queryUrl, httpStatus: res.status, detail })
      return {
        catalog: 'SkyBoT',
        status: 'not_run',
        reason: `http_${res.status}`,
        radiusArcsec: SKYBOT_RADIUS_ARCSEC,
        queryUrl,
        browserUrl: queryUrl,
        queriedAtUtc: nowUtc,
        matchCount: 0,
        matches: [],
        rawSummary: detail,
        attempts,
      }
    }

    if (!rawText.trim()) {
      attempts.push({ url: queryUrl, httpStatus: res.status, detail: `HTTP ${res.status} empty body (0 SSO)` })
      return {
        catalog: 'SkyBoT',
        status: 'no_match',
        radiusArcsec: SKYBOT_RADIUS_ARCSEC,
        queryUrl,
        browserUrl: queryUrl,
        queriedAtUtc: nowUtc,
        matchCount: 0,
        matches: [],
        rawSummary: `0 known Solar System objects in ${SKYBOT_RADIUS_ARCSEC}" cone`,
        attempts,
      }
    }

    let json: {
      flag?: number
      message?: string
      columns?: Array<{ name?: string }>
      data?: Array<Array<unknown> | Record<string, unknown>>
    }
    try {
      json = JSON.parse(rawText)
    } catch {
      const detail = `Non-JSON (${res.status}): ${cleanSnippet(rawText) || 'empty body'}`
      attempts.push({ url: queryUrl, httpStatus: res.status, detail })
      return {
        catalog: 'SkyBoT',
        status: 'not_run',
        reason: 'parse_error',
        radiusArcsec: SKYBOT_RADIUS_ARCSEC,
        queryUrl,
        browserUrl: queryUrl,
        queriedAtUtc: nowUtc,
        matchCount: 0,
        matches: [],
        rawSummary: detail,
        attempts,
      }
    }

    if (json.flag === -1) {
      const msg = json.message || 'SkyBoT returned flag=-1'
      attempts.push({ url: queryUrl, httpStatus: res.status, detail: msg })
      return {
        catalog: 'SkyBoT',
        status: 'not_run',
        reason: 'skybot_error',
        radiusArcsec: SKYBOT_RADIUS_ARCSEC,
        queryUrl,
        browserUrl: queryUrl,
        queriedAtUtc: nowUtc,
        matchCount: 0,
        matches: [],
        rawSummary: msg,
        attempts,
      }
    }

    const cols = Array.isArray(json.columns) ? json.columns.map((c) => String(c?.name ?? '').toLowerCase()) : []
    const rows = Array.isArray(json.data) ? json.data : []
    const matches: SkybotMatch[] = rows.map((row) => {
      const rec: Record<string, unknown> = {}
      if (Array.isArray(row)) {
        cols.forEach((col, i) => {
          rec[col] = row[i]
        })
      } else if (row && typeof row === 'object') {
        for (const [k, v] of Object.entries(row)) rec[k.toLowerCase()] = v
      }
      const sep = Number(rec.sep ?? rec.dist ?? rec.posunc ?? 0)
      const mv = rec.mv !== undefined && rec.mv !== null ? Number(rec.mv) : null
      const err = rec.errpos !== undefined && rec.errpos !== null ? Number(rec.errpos) : null
      return {
        name: String(rec.name ?? rec.num ?? 'Known SSO'),
        className: String(rec.type ?? rec.class ?? 'Solar System Object'),
        mv: mv !== null && Number.isFinite(mv) ? Number(mv.toFixed(2)) : null,
        errArcsec: err !== null && Number.isFinite(err) ? Number(err.toFixed(2)) : null,
        sepArcsec: Number.isFinite(sep) ? Number(sep.toFixed(2)) : 0,
      }
    })

    attempts.push({ url: queryUrl, httpStatus: res.status, detail: `200 OK (flag=${json.flag}, ${matches.length} SSO)` })
    return {
      catalog: 'SkyBoT',
      status: matches.length > 0 ? 'match' : 'no_match',
      radiusArcsec: SKYBOT_RADIUS_ARCSEC,
      queryUrl,
      browserUrl: queryUrl,
      queriedAtUtc: nowUtc,
      matchCount: matches.length,
      matches,
      rawSummary:
        matches.length > 0
          ? matches.map((m) => `${m.name} [${m.className}] (sep ${m.sepArcsec}", V=${m.mv ?? 'n/a'})`).join('; ')
          : `0 known Solar System objects in ${SKYBOT_RADIUS_ARCSEC}" cone`,
      attempts,
    }
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError'
    const detail = isAbort ? `Timeout (${timeoutMs}ms)` : `Network err: ${err instanceof Error ? err.message : 'unknown'}`
    attempts.push({ url: queryUrl, httpStatus: null, detail })
    return {
      catalog: 'SkyBoT',
      status: 'not_run',
      reason: isAbort ? 'timeout' : 'network_error',
      radiusArcsec: SKYBOT_RADIUS_ARCSEC,
      queryUrl,
      browserUrl: queryUrl,
      queriedAtUtc: nowUtc,
      matchCount: 0,
      matches: [],
      rawSummary: detail,
      attempts,
    }
  }
}

export function makeNotApplicableCrossMatch(ra: number, dec: number, epochIso: string): CrossMatchBundle {
  const simbadUrls = buildSimbadUrls(ra, dec)
  const gaiaUrls = buildGaiaUrls(ra, dec, 1)
  const skybotUrl = buildSkybotUrl(ra, dec, epochIso)
  return {
    simbad: {
      catalog: 'SIMBAD',
      status: 'not_applicable',
      reason: 'fast_mover_scout_tracklet',
      radiusArcsec: STAR_RADIUS_ARCSEC,
      queryUrl: simbadUrls.idiaTapUrl,
      browserUrl: simbadUrls.harvardWebUrl,
      queriedAtUtc: null,
      matchCount: 0,
      matches: [],
      rawSummary: 'Not applicable (moving Solar System NEOCP tracklet)',
      attempts: [],
    },
    gaia: {
      catalog: 'Gaia DR3',
      status: 'not_applicable',
      reason: 'fast_mover_scout_tracklet',
      radiusArcsec: STAR_RADIUS_ARCSEC,
      queryUrl: gaiaUrls.queryUrl,
      browserUrl: gaiaUrls.browserUrl,
      queriedAtUtc: null,
      matchCount: 0,
      matches: [],
      rawSummary: 'Not applicable (moving Solar System NEOCP tracklet)',
      attempts: [],
    },
    skybot: {
      catalog: 'SkyBoT',
      status: 'not_applicable',
      reason: 'unconfirmed_scout_tracklet',
      radiusArcsec: SKYBOT_RADIUS_ARCSEC,
      queryUrl: skybotUrl,
      browserUrl: skybotUrl,
      queriedAtUtc: null,
      matchCount: 0,
      matches: [],
      rawSummary: 'Not applicable (unconfirmed NEOCP tracklet already from JPL Scout)',
      attempts: [],
    },
  }
}

export function makeSkippedCrossMatch(ra: number, dec: number, epochIso: string, reason: string): CrossMatchBundle {
  const simbadUrls = buildSimbadUrls(ra, dec)
  const gaiaUrls = buildGaiaUrls(ra, dec, 1)
  const skybotUrl = buildSkybotUrl(ra, dec, epochIso)
  return {
    simbad: {
      catalog: 'SIMBAD',
      status: 'not_run',
      reason,
      radiusArcsec: STAR_RADIUS_ARCSEC,
      queryUrl: simbadUrls.idiaTapUrl,
      browserUrl: simbadUrls.harvardWebUrl,
      queriedAtUtc: null,
      matchCount: 0,
      matches: [],
      rawSummary: `Not run (${reason})`,
      attempts: [],
    },
    gaia: {
      catalog: 'Gaia DR3',
      status: 'not_run',
      reason,
      radiusArcsec: STAR_RADIUS_ARCSEC,
      queryUrl: gaiaUrls.queryUrl,
      browserUrl: gaiaUrls.browserUrl,
      queriedAtUtc: null,
      matchCount: 0,
      matches: [],
      rawSummary: `Not run (${reason})`,
      attempts: [],
    },
    skybot: {
      catalog: 'SkyBoT',
      status: 'not_run',
      reason,
      radiusArcsec: SKYBOT_RADIUS_ARCSEC,
      queryUrl: skybotUrl,
      browserUrl: skybotUrl,
      queriedAtUtc: null,
      matchCount: 0,
      matches: [],
      rawSummary: `Not run (${reason})`,
      attempts: [],
    },
  }
}

export async function runSingleCrossMatch(
  ra: number,
  dec: number,
  epochIso: string,
  bypassCache = false,
): Promise<CrossMatchBundle> {
  const key = `${ra.toFixed(5)},${dec.toFixed(5)},${epochIso.slice(0, 13)}`
  const cached = crossMatchCache.get(key)
  if (!bypassCache && cached && cached.expiresAt > Date.now()) {
    return cached.bundle
  }

  const [simbad, skybot] = await Promise.all([
    querySimbad(ra, dec, SINGLE_TIMEOUT_MS),
    querySkybot(ra, dec, epochIso, SINGLE_TIMEOUT_MS),
  ])
  const gaia = await queryGaiaOnly(ra, dec, SINGLE_TIMEOUT_MS, simbad.matches)
  const bundle: CrossMatchBundle = { simbad, gaia, skybot }

  if (simbad.status !== 'not_run' || gaia.status !== 'not_run' || skybot.status !== 'not_run') {
    crossMatchCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, bundle })
  }
  return bundle
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function runBatchCrossMatch(
  coords: Array<{ id: string; ra: number; dec: number; epochIso: string }>,
  options: { maxBudgetMs?: number; concurrency?: number; spacingMs?: number; timeoutMs?: number; skipGaia?: boolean } = {},
): Promise<Map<string, CrossMatchBundle>> {
  const maxBudgetMs = options.maxBudgetMs ?? 8000
  const concurrency = options.concurrency ?? 2
  const spacingMs = options.spacingMs ?? 80
  const timeoutMs = options.timeoutMs ?? DEFAULT_BATCH_TIMEOUT_MS
  const skipGaia = Boolean(options.skipGaia)
  const startTime = Date.now()
  const results = new Map<string, CrossMatchBundle>()
  let simbadRateLimited = false
  let index = 0

  async function worker() {
    while (index < coords.length) {
      const myIdx = index++
      const item = coords[myIdx]

      if (Date.now() - startTime > maxBudgetMs) {
        results.set(item.id, makeSkippedCrossMatch(item.ra, item.dec, item.epochIso, 'batch_time_budget_exceeded'))
        continue
      }

      const key = `${item.ra.toFixed(5)},${item.dec.toFixed(5)},${item.epochIso.slice(0, 13)}`
      const cached = crossMatchCache.get(key)
      if (cached && cached.expiresAt > Date.now()) {
        results.set(item.id, cached.bundle)
        continue
      }

      const simbadUrls = buildSimbadUrls(item.ra, item.dec)
      const gaiaUrls = buildGaiaUrls(item.ra, item.dec, 1)

      const [simbad, skybot] = await Promise.all([
        simbadRateLimited
          ? Promise.resolve<CatalogQueryResult<SimbadMatch>>({
              catalog: 'SIMBAD',
              status: 'not_run',
              reason: 'skipped_after_rate_limit',
              radiusArcsec: STAR_RADIUS_ARCSEC,
              queryUrl: simbadUrls.idiaTapUrl,
              browserUrl: simbadUrls.harvardWebUrl,
              queriedAtUtc: null,
              matchCount: 0,
              matches: [],
              rawSummary: 'Not run (rate limit backoff)',
              attempts: [],
            })
          : querySimbad(item.ra, item.dec, timeoutMs),
        querySkybot(item.ra, item.dec, item.epochIso, timeoutMs),
      ])

      if (simbad.reason?.startsWith('rate_limited')) simbadRateLimited = true

      let gaia: CatalogQueryResult<GaiaMatch>
      if (skipGaia) {
        const simbadGaia = extractGaiaIdFromSimbad(simbad.matches)
        gaia =
          simbadGaia.length > 0
            ? {
                catalog: 'Gaia DR3',
                status: 'match',
                radiusArcsec: STAR_RADIUS_ARCSEC,
                queryUrl: gaiaUrls.queryUrl,
                browserUrl: gaiaUrls.browserUrl,
                queriedAtUtc: new Date().toISOString(),
                matchCount: simbadGaia.length,
                matches: simbadGaia,
                rawSummary: `${simbadGaia.map((m) => `Gaia DR3 ${m.sourceId} (${m.sepArcsec}")`).join('; ')} [from SIMBAD]`,
                attempts: [],
              }
            : {
                catalog: 'Gaia DR3',
                status: 'not_run',
                reason: 'pending_dedicated_gaia_call',
                radiusArcsec: STAR_RADIUS_ARCSEC,
                queryUrl: gaiaUrls.queryUrl,
                browserUrl: gaiaUrls.browserUrl,
                queriedAtUtc: null,
                matchCount: 0,
                matches: [],
                rawSummary: 'Pending dedicated /api/gaia call',
                attempts: [],
              }
      } else {
        gaia = await queryGaiaOnly(item.ra, item.dec, timeoutMs, simbad.matches)
      }

      const bundle: CrossMatchBundle = { simbad, gaia, skybot }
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
