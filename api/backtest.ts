import { runBatchCrossMatch } from './_lib/crossmatch.js'
import { evaluateSkepticRules, RULES_VERSION } from './_lib/skeptic.js'
import type { BacktestClass, BacktestEvaluatedObject, BacktestVariantEval, BenchmarkSeedItem, LightCurvePoint, MotionTelemetry, SimbadTypeMatchStatus, SkyCandidate } from './_lib/types.js'

export const config = { maxDuration: 30 }

const DEV_OID_SET = new Set<string>([
  'ZTF18aaqskoy', 'ZTF18abddmrf', 'ZTF18abdfazk', 'ZTF18abdrmin', 'ZTF18abdmgab',
  'ZTF18aarwmop', 'ZTF19aatvnvi', 'ZTF23aaabcgy', 'ZTF23aaabdzs', 'ZTF17aaacfxd',
  'ZTF18abbkvwg', 'ZTF18abdlzpm', 'ZTF18aazndjw', 'ZTF18abmawng', 'ZTF17aaaaabx',
  'ZTF26aclfoll', 'ZTF26aclfolj', 'ZTF26aclfodg', 'ZTF26aclfnzr', 'ZTF26aclfnzh',
  'ZTF23aaafwqn', 'ZTF23aaakpjl', 'ZTF23aaamhtz', 'ZTF23aanxmbf', 'ZTF19aavotva',
])

interface ALeRCEObjectRow { oid?: string; meanra?: number; meandec?: number; ndet?: number; classrf?: string; pclassrf?: number; lastmjd?: number }
interface ALeRCEDetectionRow { candid?: number | string; mjd?: number; fid?: number; magpsf?: number; sigmapsf?: number; rb?: number; drb?: number; ra?: number; dec?: number; isdiffpos?: number; ssdistnr?: number | null; ssmagnr?: number | null; ssnamenr?: string | null }

const toNum = (raw: unknown): number | null => (raw === null || raw === undefined || raw === '' ? null : Number.isFinite(Number(raw)) ? Number(raw) : null)
const median = (vals: number[]): number | null => { if (!vals.length) return null; const s = [...vals].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m] }
const fidToBand = (fid: unknown): 'g' | 'r' | 'i' | 'unknown' => (fid === 1 ? 'g' : fid === 2 ? 'r' : fid === 3 ? 'i' : 'unknown')

function computeScatterArcsec(rows: ALeRCEDetectionRow[]): number | null {
  const pts = rows.filter((r) => typeof r.ra === 'number' && typeof r.dec === 'number'); if (pts.length < 2) return null
  const mRa = pts.reduce((s, p) => s + p.ra!, 0) / pts.length; const mDec = pts.reduce((s, p) => s + p.dec!, 0) / pts.length
  const cosDec = Math.cos((mDec * Math.PI) / 180)
  return Number(Math.sqrt(pts.map((p) => ((p.ra! - mRa) * cosDec * 3600) ** 2 + ((p.dec! - mDec) * 3600) ** 2).reduce((a, b) => a + b, 0) / pts.length).toFixed(3))
}

function classifySimbadOtype(status: SkyCandidate['crossMatch']['simbad']['status'], otype: string | null, cls: BacktestClass): SimbadTypeMatchStatus {
  if (status === 'not_applicable') return 'not_applicable'; if (status === 'not_run') return 'not_run'; if (status === 'no_match' || !otype) return 'no_match'
  if (cls === 'AGN') return /^(AGN|QSO|Sy|Sey|BLL|Bla|LIN|EmG|G$|Gi|IG)/i.test(otype) ? 'type_match' : 'other_match'
  if (cls === 'CV_STAR') return /^(CV|No|DN|V\*|\*|EB|RR|LP|WD|AM|DQ|UG)/i.test(otype) ? 'type_match' : 'other_match'
  if (cls === 'SN') return /^SN/i.test(otype) ? 'type_match' : 'other_match'
  return 'other_match'
}

async function fetchBtsCsvStream(targetSnCount: number) {
  const url = 'https://sites.astro.caltech.edu/ztf/bts/explorer.php?format=csv'
  const c = new AbortController(); const t = setTimeout(() => c.abort(), 7500)
  let httpStatus: number | null = null; let bytesRead = 0; let text = ''; let errMsg: string | null = null
  try {
    const res = await fetch(url, { signal: c.signal, headers: { 'User-Agent': 'SkySieve-AI/0.6' } })
    httpStatus = res.status
    if (!res.ok) return { text: '', log: { url, httpStatus, bytesRead: 0, linesRead: 0, snPicked: 0, error: `HTTP ${res.status}` } }
    const reader = res.body?.getReader()
    if (!reader) {
      text = await res.text(); bytesRead = text.length
    } else {
      const dec = new TextDecoder()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        text += dec.decode(value, { stream: true }); bytesRead += value.byteLength
        // Stop early once we have enough rows (or 900 KB) so Vercel Hobby never times out
        const snMatches = (text.match(/^ZTF\d{2}[a-z]+,[^,]*,[^,]*,[^,]*,[^,]*,[^,]*,[^,]*,[^,]*,[^,]*,[^,]*,SN/gm) ?? []).length
        if (snMatches >= targetSnCount + 40 || bytesRead >= 900_000) { void reader.cancel(); break }
      }
    }
  } catch (err) {
    errMsg = err instanceof Error && err.name === 'AbortError' ? (bytesRead > 5000 ? null : 'Timeout (>7.5s)') : (err instanceof Error ? err.message : 'Network error')
  } finally { clearTimeout(t) }
  const linesRead = text ? text.split('\n').length : 0
  return { text, log: { url, httpStatus, bytesRead, linesRead, snPicked: 0, samplePreview: text.slice(0, 140).replace(/\s+/g, ' '), error: errMsg } }
}

async function fetchJsonTimeout<T>(url: string, ms = 4500): Promise<{ ok: boolean; status: number | null; data: T | null }> {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), ms)
  try { const r = await fetch(url, { signal: c.signal, headers: { 'User-Agent': 'SkySieve-AI/0.6' } }); return r.ok ? { ok: true, status: r.status, data: (await r.json()) as T } : { ok: false, status: r.status, data: null } } catch { return { ok: false, status: null, data: null } } finally { clearTimeout(t) }
}

async function buildHoldoutSeedCohort(perClass: number) {
  const target = Math.min(80, Math.max(20, perClass)); const fetchSize = target + 30
  const [bts, agnRes, cvRes, bogusRes, astRes] = await Promise.all([
    fetchBtsCsvStream(target),
    fetchJsonTimeout<{ items?: ALeRCEObjectRow[] }>(`https://api.alerce.online/ztf/v1/objects/?classifier=lc_classifier&class=AGN&ndet=20&firstmjd=58650&page=1&page_size=${fetchSize}`, 5000),
    fetchJsonTimeout<{ items?: ALeRCEObjectRow[] }>(`https://api.alerce.online/ztf/v1/objects/?classifier=lc_classifier&class=CV%2FNova&ndet=20&firstmjd=58650&page=1&page_size=${fetchSize}`, 5000),
    fetchJsonTimeout<{ items?: ALeRCEObjectRow[] }>(`https://api.alerce.online/ztf/v1/objects/?classifier=stamp_classifier&class=bogus&order_by=lastmjd&order_mode=DESC&page=1&page_size=${fetchSize}`, 5000),
    fetchJsonTimeout<{ items?: ALeRCEObjectRow[] }>(`https://api.alerce.online/ztf/v1/objects/?classifier=stamp_classifier&class=asteroid&order_by=lastmjd&order_mode=DESC&page=1&page_size=${fetchSize}`, 5000),
  ])

  const out: BenchmarkSeedItem[] = []; const seen = new Set<string>(DEV_OID_SET)
  let snCount = 0
  if (bts.text) {
    const parsed: Array<{ oid: string; iauId: string | null; snType: string }> = []
    for (const line of bts.text.split('\n').slice(1)) {
      const cols = line.split(','); if (cols.length < 11) continue
      const oid = cols[0]?.trim(); const iauId = cols[1]?.trim() || null; const snType = cols[10]?.trim() || ''
      if (oid && oid.startsWith('ZTF') && !seen.has(oid) && /^SN/i.test(snType)) parsed.push({ oid, iauId, snType })
    }
    const post2019 = parsed.filter((s) => !s.oid.startsWith('ZTF17') && !s.oid.startsWith('ZTF18'))
    const ordered = post2019.length >= target ? post2019 : [...post2019, ...parsed.filter((s) => s.oid.startsWith('ZTF17') || s.oid.startsWith('ZTF18'))]
    for (const s of ordered) {
      if (snCount >= target) break; if (seen.has(s.oid)) continue
      seen.add(s.oid); out.push({ oid: s.oid, expectedClass: 'SN', labelText: s.snType, labelSource: 'TNS / ZTF BTS Spectroscopic', iauId: s.iauId }); snCount += 1
    }
  }
  bts.log.snPicked = snCount

  const counts: Record<BacktestClass, number> = { SN: snCount, AGN: 0, CV_STAR: 0, BOGUS_ARTIFACT: 0, ASTEROID: 0 }
  const pushAlerce = (rows: ALeRCEObjectRow[] | undefined, cls: BacktestClass, label: string, src: BenchmarkSeedItem['labelSource']) => {
    for (const r of rows ?? []) {
      if (counts[cls] >= target) break
      const oid = String(r.oid || '').trim(); if (!oid || seen.has(oid)) continue
      seen.add(oid); out.push({ oid, expectedClass: cls, labelText: label, labelSource: src, iauId: null }); counts[cls] += 1
    }
  }
  pushAlerce(agnRes.data?.items, 'AGN', 'AGN', 'ALeRCE lc_classifier (classifier label, not ground truth)')
  pushAlerce(cvRes.data?.items, 'CV_STAR', 'CV/Nova', 'ALeRCE lc_classifier (classifier label, not ground truth)')
  pushAlerce(bogusRes.data?.items, 'BOGUS_ARTIFACT', 'Bogus Artifact', 'ALeRCE stamp_classifier (classifier label, not ground truth)')
  pushAlerce(astRes.data?.items, 'ASTEROID', 'Asteroid', 'ALeRCE stamp_classifier (classifier label, not ground truth)')

  const missingClasses = (Object.entries(counts) as Array<[BacktestClass, number]>).filter(([, n]) => n === 0).map(([c]) => c)
  return { items: out, counts, missingClasses, btsLog: bts.log }
}

function buildVariantCandidate(seed: BenchmarkSeedItem, allSortedDet: ALeRCEDetectionRow[], subsetDet: ALeRCEDetectionRow[], variant: 'first_alert' | 'first_3_days', crossMatch: SkyCandidate['crossMatch'], firstRa: number, firstDec: number, firstEpochIso: string): BacktestVariantEval {
  const lightCurve: LightCurvePoint[] = subsetDet.slice(-30).map((d) => ({ mjd: Number(d.mjd!.toFixed(5)), magpsf: Number(d.magpsf!.toFixed(3)), sigmapsf: typeof d.sigmapsf === 'number' ? Number(d.sigmapsf.toFixed(3)) : null, band: fidToBand(d.fid), rb: typeof d.rb === 'number' ? Number(d.rb.toFixed(3)) : null, drb: typeof d.drb === 'number' ? Number(d.drb.toFixed(4)) : null, isdiffpos: typeof d.isdiffpos === 'number' ? d.isdiffpos : null }))
  const firstDet = allSortedDet[0]; const latestInWindow = subsetDet[subsetDet.length - 1]; const latestPt = lightCurve[lightCurve.length - 1] ?? null
  const rbValues = subsetDet.map((d) => d.rb).filter((v): v is number => typeof v === 'number'); const drbValues = subsetDet.map((d) => d.drb).filter((v): v is number => typeof v === 'number')
  const diffFlags = subsetDet.map((d) => d.isdiffpos).filter((v): v is number => typeof v === 'number')
  const posDiffFraction = diffFlags.length > 0 ? Number((diffFlags.filter((v) => v === 1).length / diffFlags.length).toFixed(3)) : null
  const scatter = computeScatterArcsec(subsetDet)
  const rawSsDist = toNum(latestInWindow?.ssdistnr); const ssDistArcsec = rawSsDist !== null && rawSsDist >= 0 ? Number(rawSsDist.toFixed(2)) : null
  const ssName = latestInWindow?.ssnamenr && latestInWindow.ssnamenr !== 'null' ? String(latestInWindow.ssnamenr).trim() : null
  const rawSsMag = toNum(latestInWindow?.ssmagnr); const ssMag = rawSsMag !== null && rawSsMag > 0 && rawSsMag < 40 ? Number(rawSsMag.toFixed(2)) : null

  const motion: MotionTelemetry = { available: true, basis: 'ztf_detection_scatter', posRateArcsecMin: 0, paDeg: null, dRaArcsecMin: 0, dDecArcsecMin: 0, note: `Truncated (${variant}: ${subsetDet.length}/${allSortedDet.length}).` }
  const ztfMetrics: SkyCandidate['ztfMetrics'] = { rfClass: seed.labelText, rfProb: null, medianRb: median(rbValues) !== null ? Number(median(rbValues)!.toFixed(4)) : null, medianDrb: median(drbValues) !== null ? Number(median(drbValues)!.toFixed(4)) : null, positiveDiffFraction: posDiffFraction, astrometricScatterArcsec: scatter, detectionsFetched: true, ssDistArcsec, ssName, ssMag }
  const evidence: SkyCandidate['evidence'] = { apiSummaryUrl: `https://api.alerce.online/ztf/v1/objects/${encodeURIComponent(seed.oid)}`, apiEphemerisUrl: null, detectionsApiUrl: `https://api.alerce.online/ztf/v1/objects/${encodeURIComponent(seed.oid)}/detections`, probabilitiesApiUrl: `https://api.alerce.online/ztf/v1/objects/${encodeURIComponent(seed.oid)}/probabilities`, explorerUrl: `https://alerce.online/object/${encodeURIComponent(seed.oid)}` }
  const skeptic = evaluateSkepticRules({ id: seed.oid, iauId: seed.iauId, archive: 'ZTF / ALeRCE', detections: subsetDet.length, apparentMagnitude: latestPt ? latestPt.magpsf : null, apparentMagnitudeBand: latestPt ? latestPt.band : null, isFirstAlertVariant: variant === 'first_alert', alertMjd: typeof latestInWindow?.mjd === 'number' ? latestInWindow.mjd : null, scoutMetrics: null, ztfMetrics, crossMatch, evidence })
  const candidate: SkyCandidate = { id: seed.oid, archive: 'ZTF / ALeRCE', classification: seed.labelText, ra: firstRa, dec: firstDec, apparentMagnitude: latestPt ? latestPt.magpsf : null, apparentMagnitudeBand: latestPt ? latestPt.band : null, absoluteMagnitudeH: null, detections: subsetDet.length, lastSeenUtc: firstEpochIso.replace('T', ' ').slice(0, 16) + ' UTC', scoutMetrics: null, ztfMetrics, lightCurve, motion, crossMatch, skeptic, evidence }

  const ok = skeptic.rules.find((r) => r.id === 'real_bogus_score')?.status === 'PASS' && skeptic.rules.find((r) => r.id === 'catalog_coincidence')?.status !== 'FLAG' && skeptic.rules.find((r) => r.id === 'solar_system_match')?.status !== 'FLAG' && skeptic.rules.find((r) => r.id === 'magnitude_plausibility')?.status === 'PASS'
  const simbadOtype = crossMatch.simbad.matches[0]?.otype ?? null
  return { variant, rulesVersion: RULES_VERSION, truncatedDetections: subsetDet.length, totalDetectionsAvailable: allSortedDet.length, t0Mjd: typeof firstDet.mjd === 'number' ? Number(firstDet.mjd.toFixed(5)) : null, t0Candid: firstDet.candid ? String(firstDet.candid) : null, rbFieldUsed: skeptic.rbFieldUsed, rbThresholdUsed: skeptic.rbThresholdUsed, drbSelectionReason: skeptic.drbSelectionReason, triagedAsTransientCandidate: ok, simbadTypeMatch: classifySimbadOtype(crossMatch.simbad.status, simbadOtype, seed.expectedClass), simbadMatchedOtype: simbadOtype, candidate }
}

export default async function handler(req: any, res: any) {
  if (req.method === 'GET' && String(req?.query?.action || '') === 'seed') {
    const perClass = Number(req?.query?.per_class || 50)
    const built = await buildHoldoutSeedCohort(Number.isFinite(perClass) ? perClass : 50)
    return res.status(200).json({ ok: built.missingClasses.length === 0, rulesVersion: RULES_VERSION, generatedAtUtc: new Date().toISOString(), counts: built.counts, missingClasses: built.missingClasses, btsLog: built.btsLog, total: built.items.length, items: built.items })
  }
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Use POST or GET ?action=seed' })

  try {
    const items = (Array.isArray(req.body?.items) ? req.body.items : []) as BenchmarkSeedItem[]
    const slice = items.slice(0, 2); if (slice.length === 0) return res.status(400).json({ ok: false, error: 'No items' })
    const skipped: Array<{ oid: string; reason: string }> = []
    const detPayloads = await Promise.all(
      slice.map(async (seed) => {
        const resDet = await fetchJsonTimeout<unknown>(`https://api.alerce.online/ztf/v1/objects/${encodeURIComponent(seed.oid)}/detections`, 3400)
        if (!resDet.ok) { skipped.push({ oid: seed.oid, reason: resDet.status ? `ALeRCE HTTP ${resDet.status}` : 'ALeRCE timeout (>3.4s)' }); return null }
        const sorted = Array.isArray(resDet.data) ? (resDet.data as ALeRCEDetectionRow[]).filter((d) => typeof d.mjd === 'number' && typeof d.magpsf === 'number' && typeof d.ra === 'number' && typeof d.dec === 'number').sort((a, b) => a.mjd! - b.mjd!) : []
        if (sorted.length === 0) { skipped.push({ oid: seed.oid, reason: '0 valid detections' }); return null }
        const first = sorted[0]
        return { seed, sorted, firstAlertCandid: first.candid ? String(first.candid) : null, firstRa: Number(first.ra!.toFixed(5)), firstDec: Number(first.dec!.toFixed(5)), firstEpochIso: new Date((first.mjd! - 40587) * 86400 * 1000).toISOString().slice(0, 19) + 'Z' }
      }),
    )
    const valid = detPayloads.filter((x): x is NonNullable<typeof x> => x !== null)
    const crossMatchMap = valid.length > 0 ? await runBatchCrossMatch(valid.map((v) => ({ id: v.seed.oid, ra: v.firstRa, dec: v.firstDec, epochIso: v.firstEpochIso })), { maxBudgetMs: 5200, concurrency: 2, spacingMs: 30, timeoutMs: 4800, skipGaia: true }) : new Map()
    const evaluated: BacktestEvaluatedObject[] = valid.map((v) => {
      const cm = crossMatchMap.get(v.seed.oid)!; const t0 = v.sorted[0].mjd!
      return { seed: v.seed, firstAlertCandid: v.firstAlertCandid, firstAlertIso: v.firstEpochIso, firstAlert: buildVariantCandidate(v.seed, v.sorted, [v.sorted[0]], 'first_alert', cm, v.firstRa, v.firstDec, v.firstEpochIso), first3Days: buildVariantCandidate(v.seed, v.sorted, v.sorted.filter((d) => d.mjd! <= t0 + 3.0), 'first_3_days', cm, v.firstRa, v.firstDec, v.firstEpochIso) }
    })
    return res.status(200).json({ ok: true, rulesVersion: RULES_VERSION, evaluatedAtUtc: new Date().toISOString(), evaluated, skipped })
  } catch (err) { return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Backtest failed' }) }
}
