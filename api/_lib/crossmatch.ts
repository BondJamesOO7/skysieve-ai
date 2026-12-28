import type { CatalogQueryResult, CrossMatchBundle, GaiaMatch, QueryAttemptLog, SimbadMatch, SkybotMatch } from './types.js'

const STAR_RADIUS_ARCSEC = 3
const STAR_RADIUS_DEG = STAR_RADIUS_ARCSEC / 3600
const SKYBOT_RADIUS_ARCSEC = 30
const CACHE_TTL_MS = 30 * 60 * 1000
const DEFAULT_BATCH_TIMEOUT_MS = 4800
const SINGLE_TIMEOUT_MS = 10000
const STANDARD_HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible; SkySieveAI/0.6; +https://skysieve-ai-five.vercel.app)', Accept: 'application/json, text/plain, text/html, */*' }

const crossMatchCache = new Map<string, { expiresAt: number; bundle: CrossMatchBundle }>()

const GAIA_MIRRORS = [
  { name: 'NOIRLab Data Lab', endpoint: 'https://datalab.noirlab.edu/tap/sync', table: 'gaia_dr3.gaia_source', mode: 'icrs' as const },
  { name: 'ESA Gaia TAP', endpoint: 'https://gea.esac.esa.int/tap-server/tap/sync', table: 'gaiadr3.gaia_source', mode: 'plain' as const },
  { name: 'CDS VizieR TAP (I/355/gaiadr3)', endpoint: 'https://tapvizier.cds.unistra.fr/TAPVizieR/tap/sync', table: '"I/355/gaiadr3"', mode: 'vizier' as const },
] as const

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const cleanSnippet = (text: string, max = 110) => text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)

function haversineArcsec(ra1: number, dec1: number, ra2: number, dec2: number): number {
  const r = Math.PI / 180
  const a = Math.sin(((dec2 - dec1) * r) / 2) ** 2 + Math.cos(dec1 * r) * Math.cos(dec2 * r) * Math.sin(((ra2 - ra1) * r) / 2) ** 2
  return Number((((2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)))) * 180) / Math.PI * 3600).toFixed(3))
}

export function extractGaiaIdFromSimbad(matches: SimbadMatch[]): GaiaMatch[] {
  const out: GaiaMatch[] = []
  for (const m of matches) {
    const hit = m.mainId.match(/Gaia\s+E?DR3\s+(\d+)/i)
    if (hit?.[1]) out.push({ sourceId: hit[1], ra: m.ra, dec: m.dec, photGMeanMag: null, parallax: null, pmra: null, pmdec: null, sepArcsec: m.sepArcsec })
  }
  return out
}

export function buildSimbadUrls(ra: number, dec: number) {
  const raStr = ra.toFixed(6); const decStr = dec.toFixed(6); const radStr = STAR_RADIUS_DEG.toFixed(9)
  const adql = `SELECT TOP 5 main_id, ra, dec, otype FROM basic WHERE CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', ${raStr}, ${decStr}, ${radStr})) = 1`
  const idiaTapUrl = `https://simbad.idia.ac.za/simbad/sim-tap/sync?request=doQuery&lang=adql&format=json&query=${encodeURIComponent(adql)}`
  const harvardWebUrl = `https://simbad.cfa.harvard.edu/simbad/sim-coo?Coord=${raStr}+${dec >= 0 ? '%2B' : ''}${decStr}&Radius=${STAR_RADIUS_ARCSEC}&Radius.unit=arcsec`
  return { idiaTapUrl, harvardWebUrl, harvardAsciiUrl: `${harvardWebUrl}&output.format=ASCII` }
}

export function buildGaiaUrls(ra: number, dec: number, mirrorIdx = 0) {
  const m = GAIA_MIRRORS[mirrorIdx] ?? GAIA_MIRRORS[0]
  const raStr = ra.toFixed(6); const decStr = dec.toFixed(6); const radStr = STAR_RADIUS_DEG.toFixed(9)
  const adql = m.mode === 'vizier'
    ? `SELECT TOP 5 Source AS source_id, RAJ2000 AS ra, DEJ2000 AS dec, Gmag AS phot_g_mean_mag, Plx AS parallax, pmRA AS pmra, pmDE AS pmdec FROM "I/355/gaiadr3" WHERE 1 = CONTAINS(POINT('ICRS', RAJ2000, DEJ2000), CIRCLE('ICRS', ${raStr}, ${decStr}, ${radStr}))`
    : m.mode === 'icrs'
      ? `SELECT TOP 5 source_id, ra, dec, phot_g_mean_mag, parallax, pmra, pmdec FROM ${m.table} WHERE 1 = CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', ${raStr}, ${decStr}, ${radStr}))`
      : `SELECT TOP 5 source_id, ra, dec, phot_g_mean_mag, parallax, pmra, pmdec FROM ${m.table} WHERE 1 = CONTAINS(POINT(ra, dec), CIRCLE(${raStr}, ${decStr}, ${radStr}))`
  const queryUrl = `${m.endpoint}?REQUEST=doQuery&LANG=ADQL&FORMAT=json&QUERY=${encodeURIComponent(adql)}`
  return { queryUrl, browserUrl: queryUrl }
}

export function buildSkybotUrl(ra: number, dec: number, epochIso: string): string {
  const cleanEpoch = epochIso.includes('T') ? epochIso.slice(0, 19) : new Date().toISOString().slice(0, 19)
  return `https://ssp.imcce.fr/webservices/skybot/api/conesearch.php?-ep=${encodeURIComponent(cleanEpoch)}&-ra=${ra.toFixed(5)}&-dec=${dec.toFixed(5)}&-rs=${SKYBOT_RADIUS_ARCSEC}&-mime=json&-from=SkySieveAI`
}

interface TapJsonPayload { metadata?: Array<{ name?: string }>; data?: Array<Array<unknown>> }
function parseTapRows(p: TapJsonPayload): Array<Record<string, unknown>> {
  const cols = (p.metadata ?? []).map((m) => String(m?.name ?? ''))
  return (p.data ?? []).map((row) => { const r: Record<string, unknown> = {}; cols.forEach((c, i) => { r[c] = row[i] }); return r })
}

async function fetchWithTimeout(url: string, ms: number): Promise<Response> {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), ms)
  try { return await fetch(url, { signal: c.signal, headers: STANDARD_HEADERS }) } finally { clearTimeout(t) }
}

function parseHarvardSimbadAscii(text: string, ra: number, dec: number): { ok: boolean; matches: SimbadMatch[] } {
  const trimmed = text.trim()
  if (!trimmed) return { ok: false, matches: [] }
  if (trimmed.includes('No astronomical object found')) return { ok: true, matches: [] }
  const matches: SimbadMatch[] = []
  const single = trimmed.match(/^Object\s+(.+?)\s+---\s+(.+?)\s+---/m)
  if (single) { matches.push({ mainId: single[1].trim(), otype: single[2].trim(), ra, dec, sepArcsec: 0 }); return { ok: true, matches } }
  for (const line of trimmed.split('\n').map((l) => l.trim())) {
    if (!line || line.startsWith('#') || line.startsWith('---') || line.startsWith('Number of') || line.startsWith('C.D.S.') || line.startsWith('!')) continue
    if (line.includes('|')) {
      const cols = line.split('|').map((c) => c.trim())
      if (cols.length >= 4 && /^\d+$/.test(cols[0])) matches.push({ mainId: cols[2] || 'Unknown', otype: cols[3] || 'Unknown', ra, dec, sepArcsec: Number.isFinite(Number(cols[1])) ? Number(Number(cols[1]).toFixed(3)) : 0 })
    }
  }
  return matches.length > 0 || trimmed.includes('Number of objects : 0') ? { ok: true, matches } : { ok: false, matches: [] }
}

async function querySimbad(ra: number, dec: number, timeoutMs: number): Promise<CatalogQueryResult<SimbadMatch>> {
  const nowUtc = new Date().toISOString(); const { idiaTapUrl, harvardWebUrl, harvardAsciiUrl } = buildSimbadUrls(ra, dec)
  const attempts: QueryAttemptLog[] = []; let lastReason = 'network_error'
  // The official CDS service first; the two mirrors are fallbacks. It answers in the same format as IDIA.
  const cdsTapUrl = idiaTapUrl.replace('https://simbad.idia.ac.za/', 'https://simbad.cds.unistra.fr/')
  for (const ep of [{ kind: 'idia' as const, url: cdsTapUrl }, { kind: 'idia' as const, url: idiaTapUrl }, { kind: 'harvard' as const, url: harvardAsciiUrl }]) {
    try {
      const res = await fetchWithTimeout(ep.url, timeoutMs)
      if (res.ok) {
        if (ep.kind === 'idia') {
          const matches: SimbadMatch[] = parseTapRows((await res.json()) as TapJsonPayload).map((r) => {
            const mRa = Number(r.ra); const mDec = Number(r.dec)
            return { mainId: String(r.main_id ?? 'Unknown'), otype: String(r.otype ?? 'Unknown'), ra: Number.isFinite(mRa) ? mRa : ra, dec: Number.isFinite(mDec) ? mDec : dec, sepArcsec: Number.isFinite(mRa) && Number.isFinite(mDec) ? haversineArcsec(ra, dec, mRa, mDec) : 0 }
          }).sort((a, b) => a.sepArcsec - b.sepArcsec)
          attempts.push({ url: ep.url, httpStatus: res.status, detail: `200 OK (${matches.length} rows)` })
          return { catalog: 'SIMBAD', status: matches.length > 0 ? 'match' : 'no_match', radiusArcsec: STAR_RADIUS_ARCSEC, queryUrl: ep.url, browserUrl: harvardWebUrl, queriedAtUtc: nowUtc, matchCount: matches.length, matches, rawSummary: matches.length > 0 ? matches.map((m) => `${m.mainId} [${m.otype}] (${m.sepArcsec}")`).join('; ') : '0 rows within 3.0" (IDIA TAP)', attempts }
        }
        const text = await res.text(); const parsed = parseHarvardSimbadAscii(text, ra, dec)
        if (parsed.ok) {
          attempts.push({ url: ep.url, httpStatus: res.status, detail: `200 OK (${parsed.matches.length})` })
          return { catalog: 'SIMBAD', status: parsed.matches.length > 0 ? 'match' : 'no_match', radiusArcsec: STAR_RADIUS_ARCSEC, queryUrl: ep.url, browserUrl: harvardWebUrl, queriedAtUtc: nowUtc, matchCount: parsed.matches.length, matches: parsed.matches, rawSummary: parsed.matches.length > 0 ? parsed.matches.map((m) => `${m.mainId} [${m.otype}] (${m.sepArcsec}")`).join('; ') : '0 objects (Harvard CfA)', attempts }
        }
        attempts.push({ url: ep.url, httpStatus: res.status, detail: `Unparsed: ${cleanSnippet(text)}` }); lastReason = 'parse_error'; continue
      }
      const snip = cleanSnippet(await res.text().catch(() => ''))
      lastReason = res.status === 429 || res.status === 503 ? `rate_limited_http_${res.status}` : `http_${res.status}`
      attempts.push({ url: ep.url, httpStatus: res.status, detail: `HTTP ${res.status}${snip ? `: ${snip}` : ''}` })
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError'
      lastReason = isAbort ? 'timeout' : 'network_error'
      attempts.push({ url: ep.url, httpStatus: null, detail: isAbort ? `Timeout (${timeoutMs}ms)` : 'Network error' })
    }
  }
  return { catalog: 'SIMBAD', status: 'not_run', reason: lastReason, radiusArcsec: STAR_RADIUS_ARCSEC, queryUrl: idiaTapUrl, browserUrl: harvardWebUrl, queriedAtUtc: nowUtc, matchCount: 0, matches: [], rawSummary: attempts.map((a) => a.detail).join(' | '), attempts }
}

interface GaiaOutcome { ok: boolean; reason?: string; mirrorName: string; queryUrl: string; attempt: QueryAttemptLog; matches: GaiaMatch[] }
async function tryOneGaiaMirror(idx: number, ra: number, dec: number, ms: number): Promise<GaiaOutcome> {
  const m = GAIA_MIRRORS[idx]; const { queryUrl } = buildGaiaUrls(ra, dec, idx)
  try {
    const res = await fetchWithTimeout(queryUrl, ms)
    if (!res.ok) { const snip = cleanSnippet(await res.text().catch(() => '')); return { ok: false, reason: `http_${res.status}`, mirrorName: m.name, queryUrl, attempt: { url: queryUrl, httpStatus: res.status, detail: `${m.name} HTTP ${res.status}${snip ? `: ${snip}` : ''}` }, matches: [] } }
    const matches: GaiaMatch[] = parseTapRows((await res.json()) as TapJsonPayload).map((r) => {
      const mRa = Number(r.ra); const mDec = Number(r.dec); const gMag = r.phot_g_mean_mag != null ? Number(r.phot_g_mean_mag) : null
      const plx = r.parallax != null ? Number(r.parallax) : null; const pmra = r.pmra != null ? Number(r.pmra) : null; const pmdec = r.pmdec != null ? Number(r.pmdec) : null
      return { sourceId: String(r.source_id ?? ''), ra: Number.isFinite(mRa) ? mRa : ra, dec: Number.isFinite(mDec) ? mDec : dec, photGMeanMag: gMag != null && Number.isFinite(gMag) ? Number(gMag.toFixed(3)) : null, parallax: plx != null && Number.isFinite(plx) ? Number(plx.toFixed(3)) : null, pmra: pmra != null && Number.isFinite(pmra) ? Number(pmra.toFixed(3)) : null, pmdec: pmdec != null && Number.isFinite(pmdec) ? Number(pmdec.toFixed(3)) : null, sepArcsec: Number.isFinite(mRa) && Number.isFinite(mDec) ? haversineArcsec(ra, dec, mRa, mDec) : 0 }
    }).sort((a, b) => a.sepArcsec - b.sepArcsec)
    return { ok: true, mirrorName: m.name, queryUrl, attempt: { url: queryUrl, httpStatus: res.status, detail: `${m.name} 200 OK (${matches.length})` }, matches }
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError'
    return { ok: false, reason: isAbort ? 'timeout' : 'network_error', mirrorName: m.name, queryUrl, attempt: { url: queryUrl, httpStatus: null, detail: `${m.name} ${isAbort ? `Timeout (${ms}ms)` : 'Network err'}` }, matches: [] }
  }
}

export async function queryGaiaOnly(ra: number, dec: number, timeoutMs: number, simbadMatches: SimbadMatch[] = []): Promise<CatalogQueryResult<GaiaMatch>> {
  const nowUtc = new Date().toISOString()
  const outcomes = await new Promise<GaiaOutcome[]>((resolve) => {
    const col: GaiaOutcome[] = []; let done = false
    GAIA_MIRRORS.forEach((_, idx) => {
      void tryOneGaiaMirror(idx, ra, dec, timeoutMs).then((out) => {
        col.push(out)
        if (!done && out.ok) { done = true; resolve([out]) }
        else if (!done && col.length === GAIA_MIRRORS.length) { done = true; resolve(col) }
      })
    })
  })
  const win = outcomes.find((o) => o.ok)
  if (win) return { catalog: 'Gaia DR3', status: win.matches.length > 0 ? 'match' : 'no_match', radiusArcsec: STAR_RADIUS_ARCSEC, queryUrl: win.queryUrl, browserUrl: win.queryUrl, queriedAtUtc: nowUtc, matchCount: win.matches.length, matches: win.matches, rawSummary: win.matches.length > 0 ? win.matches.map((m) => `Gaia DR3 ${m.sourceId}${m.photGMeanMag != null ? ` (G=${m.photGMeanMag.toFixed(2)})` : ''} (${m.sepArcsec}")`).join('; ') : `0 rows (${win.mirrorName})`, attempts: outcomes.map((o) => o.attempt) }
  const simGaia = extractGaiaIdFromSimbad(simbadMatches); const fb = buildGaiaUrls(ra, dec, 1).queryUrl
  if (simGaia.length > 0) return { catalog: 'Gaia DR3', status: 'match', radiusArcsec: STAR_RADIUS_ARCSEC, queryUrl: fb, browserUrl: fb, queriedAtUtc: nowUtc, matchCount: simGaia.length, matches: simGaia, rawSummary: `${simGaia.map((m) => `Gaia DR3 ${m.sourceId} (${m.sepArcsec}")`).join('; ')} [reused from SIMBAD]`, attempts: outcomes.map((o) => o.attempt) }
  return { catalog: 'Gaia DR3', status: 'not_run', reason: outcomes[0]?.reason || 'network_error', radiusArcsec: STAR_RADIUS_ARCSEC, queryUrl: fb, browserUrl: fb, queriedAtUtc: nowUtc, matchCount: 0, matches: [], rawSummary: outcomes.map((o) => o.attempt.detail).join(' | '), attempts: outcomes.map((o) => o.attempt) }
}

export async function querySkybot(ra: number, dec: number, epochIso: string, timeoutMs: number, maxRetries = 1): Promise<CatalogQueryResult<SkybotMatch>> {
  const nowUtc = new Date().toISOString(); const queryUrl = buildSkybotUrl(ra, dec, epochIso); const attempts: QueryAttemptLog[] = []
  let lastReason = 'network_error'

  for (let retry = 0; retry <= maxRetries; retry++) {
    if (retry > 0) await sleep(900 * retry)
    try {
      const res = await fetchWithTimeout(queryUrl, timeoutMs)
      if (res.status === 204) {
        attempts.push({ url: queryUrl, httpStatus: 204, detail: '204 No Content (0 SSO)' })
        return { catalog: 'SkyBoT', status: 'no_match', radiusArcsec: SKYBOT_RADIUS_ARCSEC, queryUrl, browserUrl: queryUrl, queriedAtUtc: nowUtc, matchCount: 0, matches: [], rawSummary: `0 SSO in ${SKYBOT_RADIUS_ARCSEC}" (HTTP 204)`, attempts }
      }
      const rawText = await res.text()
      if (!res.ok) {
        const detail = `HTTP ${res.status}${rawText ? `: ${cleanSnippet(rawText)}` : ''}`
        attempts.push({ url: queryUrl, httpStatus: res.status, detail }); lastReason = `http_${res.status}`
        if (res.status >= 500 && retry < maxRetries) continue
        return { catalog: 'SkyBoT', status: 'not_run', reason: lastReason, radiusArcsec: SKYBOT_RADIUS_ARCSEC, queryUrl, browserUrl: queryUrl, queriedAtUtc: nowUtc, matchCount: 0, matches: [], rawSummary: detail, attempts }
      }
      if (!rawText.trim()) {
        attempts.push({ url: queryUrl, httpStatus: res.status, detail: `HTTP ${res.status} empty (0 SSO)` })
        return { catalog: 'SkyBoT', status: 'no_match', radiusArcsec: SKYBOT_RADIUS_ARCSEC, queryUrl, browserUrl: queryUrl, queriedAtUtc: nowUtc, matchCount: 0, matches: [], rawSummary: `0 SSO in ${SKYBOT_RADIUS_ARCSEC}"`, attempts }
      }
      let json: { flag?: number; message?: string; columns?: Array<{ name?: string }>; data?: Array<Array<unknown> | Record<string, unknown>> }
      try { json = JSON.parse(rawText) } catch {
        const detail = `Non-JSON (${res.status}): ${cleanSnippet(rawText)}`; attempts.push({ url: queryUrl, httpStatus: res.status, detail })
        return { catalog: 'SkyBoT', status: 'not_run', reason: 'parse_error', radiusArcsec: SKYBOT_RADIUS_ARCSEC, queryUrl, browserUrl: queryUrl, queriedAtUtc: nowUtc, matchCount: 0, matches: [], rawSummary: detail, attempts }
      }
      if (json.flag === -1) {
        const msg = json.message || 'SkyBoT flag=-1'; attempts.push({ url: queryUrl, httpStatus: res.status, detail: msg })
        return { catalog: 'SkyBoT', status: 'not_run', reason: 'skybot_error', radiusArcsec: SKYBOT_RADIUS_ARCSEC, queryUrl, browserUrl: queryUrl, queriedAtUtc: nowUtc, matchCount: 0, matches: [], rawSummary: msg, attempts }
      }
      const cols = (json.columns ?? []).map((c) => String(c?.name ?? '').toLowerCase())
      const matches: SkybotMatch[] = (json.data ?? []).map((row) => {
        const rec: Record<string, unknown> = {}
        if (Array.isArray(row)) cols.forEach((c, i) => { rec[c] = row[i] })
        else if (row && typeof row === 'object') for (const [k, v] of Object.entries(row)) rec[k.toLowerCase()] = v
        const sep = Number(rec.sep ?? rec.dist ?? rec.posunc ?? 0); const mv = rec.mv != null ? Number(rec.mv) : null; const err = rec.errpos != null ? Number(rec.errpos) : null
        return { name: String(rec.name ?? rec.num ?? 'Known SSO'), className: String(rec.type ?? rec.class ?? 'SSO'), mv: mv != null && Number.isFinite(mv) ? Number(mv.toFixed(2)) : null, errArcsec: err != null && Number.isFinite(err) ? Number(err.toFixed(2)) : null, sepArcsec: Number.isFinite(sep) ? Number(sep.toFixed(2)) : 0 }
      })
      attempts.push({ url: queryUrl, httpStatus: res.status, detail: `200 OK (flag=${json.flag}, ${matches.length} SSO)` })
      return { catalog: 'SkyBoT', status: matches.length > 0 ? 'match' : 'no_match', radiusArcsec: SKYBOT_RADIUS_ARCSEC, queryUrl, browserUrl: queryUrl, queriedAtUtc: nowUtc, matchCount: matches.length, matches, rawSummary: matches.length > 0 ? matches.map((m) => `${m.name} [${m.className}] (${m.sepArcsec}")`).join('; ') : `0 SSO in ${SKYBOT_RADIUS_ARCSEC}"`, attempts }
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError'
      lastReason = isAbort ? 'timeout' : 'network_error'
      attempts.push({ url: queryUrl, httpStatus: null, detail: isAbort ? `Timeout (${timeoutMs}ms)` : `Err: ${err instanceof Error ? err.message : 'net'}` })
    }
  }
  return { catalog: 'SkyBoT', status: 'not_run', reason: lastReason, radiusArcsec: SKYBOT_RADIUS_ARCSEC, queryUrl, browserUrl: queryUrl, queriedAtUtc: nowUtc, matchCount: 0, matches: [], rawSummary: attempts.map((a) => a.detail).join(' | '), attempts }
}

export function makeNotApplicableCrossMatch(ra: number, dec: number, epochIso: string): CrossMatchBundle {
  const s = buildSimbadUrls(ra, dec); const g = buildGaiaUrls(ra, dec, 1); const sb = buildSkybotUrl(ra, dec, epochIso)
  return {
    simbad: { catalog: 'SIMBAD', status: 'not_applicable', reason: 'fast_mover_scout_tracklet', radiusArcsec: STAR_RADIUS_ARCSEC, queryUrl: s.idiaTapUrl, browserUrl: s.harvardWebUrl, queriedAtUtc: null, matchCount: 0, matches: [], rawSummary: 'Not applicable (moving NEOCP)', attempts: [] },
    gaia: { catalog: 'Gaia DR3', status: 'not_applicable', reason: 'fast_mover_scout_tracklet', radiusArcsec: STAR_RADIUS_ARCSEC, queryUrl: g.queryUrl, browserUrl: g.browserUrl, queriedAtUtc: null, matchCount: 0, matches: [], rawSummary: 'Not applicable (moving NEOCP)', attempts: [] },
    skybot: { catalog: 'SkyBoT', status: 'not_applicable', reason: 'unconfirmed_scout_tracklet', radiusArcsec: SKYBOT_RADIUS_ARCSEC, queryUrl: sb, browserUrl: sb, queriedAtUtc: null, matchCount: 0, matches: [], rawSummary: 'Not applicable (unconfirmed NEOCP)', attempts: [] },
  }
}

export function makeSkippedCrossMatch(ra: number, dec: number, epochIso: string, reason: string): CrossMatchBundle {
  const s = buildSimbadUrls(ra, dec); const g = buildGaiaUrls(ra, dec, 1); const sb = buildSkybotUrl(ra, dec, epochIso)
  return {
    simbad: { catalog: 'SIMBAD', status: 'not_run', reason, radiusArcsec: STAR_RADIUS_ARCSEC, queryUrl: s.idiaTapUrl, browserUrl: s.harvardWebUrl, queriedAtUtc: null, matchCount: 0, matches: [], rawSummary: `Not run (${reason})`, attempts: [] },
    gaia: { catalog: 'Gaia DR3', status: 'not_run', reason, radiusArcsec: STAR_RADIUS_ARCSEC, queryUrl: g.queryUrl, browserUrl: g.browserUrl, queriedAtUtc: null, matchCount: 0, matches: [], rawSummary: `Not run (${reason})`, attempts: [] },
    skybot: { catalog: 'SkyBoT', status: 'not_run', reason, radiusArcsec: SKYBOT_RADIUS_ARCSEC, queryUrl: sb, browserUrl: sb, queriedAtUtc: null, matchCount: 0, matches: [], rawSummary: `Not run (${reason})`, attempts: [] },
  }
}

export async function runSingleCrossMatch(ra: number, dec: number, epochIso: string, bypassCache = false): Promise<CrossMatchBundle> {
  const key = `${ra.toFixed(5)},${dec.toFixed(5)},${epochIso.slice(0, 13)}`
  const cached = crossMatchCache.get(key)
  if (!bypassCache && cached && cached.expiresAt > Date.now()) return cached.bundle
  const [simbad, skybot] = await Promise.all([querySimbad(ra, dec, SINGLE_TIMEOUT_MS), querySkybot(ra, dec, epochIso, SINGLE_TIMEOUT_MS, 1)])
  const gaia = await queryGaiaOnly(ra, dec, SINGLE_TIMEOUT_MS, simbad.matches)
  const bundle: CrossMatchBundle = { simbad, gaia, skybot }
  if (simbad.status !== 'not_run' || gaia.status !== 'not_run' || skybot.status !== 'not_run') crossMatchCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, bundle })
  return bundle
}

export async function runBatchCrossMatch(
  coords: Array<{ id: string; ra: number; dec: number; epochIso: string }>,
  options: { maxBudgetMs?: number; concurrency?: number; spacingMs?: number; timeoutMs?: number; gaiaTimeoutMs?: number; skybotTimeoutMs?: number; skipGaia?: boolean } = {},
): Promise<Map<string, CrossMatchBundle>> {
  const maxBudgetMs = options.maxBudgetMs ?? 8000; const concurrency = options.concurrency ?? 2; const spacingMs = options.spacingMs ?? 80
  const timeoutMs = options.timeoutMs ?? DEFAULT_BATCH_TIMEOUT_MS; const gaiaTimeoutMs = options.gaiaTimeoutMs ?? timeoutMs; const skybotTimeoutMs = options.skybotTimeoutMs ?? timeoutMs; const skipGaia = Boolean(options.skipGaia)
  const startTime = Date.now(); const results = new Map<string, CrossMatchBundle>(); let simbadRl = false; let index = 0

  async function worker() {
    while (index < coords.length) {
      const item = coords[index++]
      if (Date.now() - startTime > maxBudgetMs) { results.set(item.id, makeSkippedCrossMatch(item.ra, item.dec, item.epochIso, 'batch_time_budget_exceeded')); continue }
      const key = `${item.ra.toFixed(5)},${item.dec.toFixed(5)},${item.epochIso.slice(0, 13)}`
      const cached = crossMatchCache.get(key)
      if (cached && cached.expiresAt > Date.now()) { results.set(item.id, cached.bundle); continue }
      const sUrls = buildSimbadUrls(item.ra, item.dec); const gUrls = buildGaiaUrls(item.ra, item.dec, 1)
      const [simbad, skybot, gaiaDirect] = await Promise.all([
        simbadRl ? Promise.resolve<CatalogQueryResult<SimbadMatch>>({ catalog: 'SIMBAD', status: 'not_run', reason: 'skipped_after_rate_limit', radiusArcsec: STAR_RADIUS_ARCSEC, queryUrl: sUrls.idiaTapUrl, browserUrl: sUrls.harvardWebUrl, queriedAtUtc: null, matchCount: 0, matches: [], rawSummary: 'Not run (rate limit)', attempts: [] }) : querySimbad(item.ra, item.dec, timeoutMs),
        querySkybot(item.ra, item.dec, item.epochIso, skybotTimeoutMs, skipGaia ? 1 : 0),
        skipGaia ? Promise.resolve<CatalogQueryResult<GaiaMatch> | null>(null) : queryGaiaOnly(item.ra, item.dec, gaiaTimeoutMs, []),
      ])
      if (simbad.reason?.startsWith('rate_limited')) simbadRl = true
      const gaiaIdsFromSimbad = extractGaiaIdFromSimbad(simbad.matches)
      let gaia: CatalogQueryResult<GaiaMatch>
      if (gaiaDirect === null) {
        gaia = gaiaIdsFromSimbad.length > 0
          ? { catalog: 'Gaia DR3', status: 'match', radiusArcsec: STAR_RADIUS_ARCSEC, queryUrl: gUrls.queryUrl, browserUrl: gUrls.browserUrl, queriedAtUtc: new Date().toISOString(), matchCount: gaiaIdsFromSimbad.length, matches: gaiaIdsFromSimbad, rawSummary: 'Reused from SIMBAD', attempts: [] }
          : { catalog: 'Gaia DR3', status: 'not_run', reason: 'pending_dedicated_gaia_call', radiusArcsec: STAR_RADIUS_ARCSEC, queryUrl: gUrls.queryUrl, browserUrl: gUrls.browserUrl, queriedAtUtc: null, matchCount: 0, matches: [], rawSummary: 'Pending /api/gaia', attempts: [] }
      } else if (gaiaDirect.status === 'not_run' && gaiaIdsFromSimbad.length > 0) {
        gaia = { ...gaiaDirect, status: 'match', reason: undefined, queriedAtUtc: new Date().toISOString(), matchCount: gaiaIdsFromSimbad.length, matches: gaiaIdsFromSimbad, rawSummary: `${gaiaIdsFromSimbad.map((m) => `Gaia DR3 ${m.sourceId} (${m.sepArcsec}\")`).join('; ')} [reused from SIMBAD]` }
      } else {
        gaia = gaiaDirect
      }
      const bundle: CrossMatchBundle = { simbad, gaia, skybot }
      if (simbad.status !== 'not_run' && gaia.status !== 'not_run') crossMatchCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, bundle })
      results.set(item.id, bundle)
      if (spacingMs > 0 && index < coords.length) await sleep(spacingMs)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, coords.length)) }, () => worker()))
  return results
}
