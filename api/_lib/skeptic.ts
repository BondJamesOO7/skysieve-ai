import type {
  ArchiveSource,
  CrossMatchBundle,
  ScoutEvidence,
  SkepticEvaluation,
  SkepticRuleResult,
} from './types'

export interface SkepticInput {
  id: string
  archive: ArchiveSource
  detections: number
  scoutMetrics: {
    arcHours: number | null
    rmsNArcsec: number | null
    neoScore: number | null
    phaScore: number | null
    uncP1Arcmin: number | null
  } | null
  ztfMetrics: {
    rfClass: string | null
    rfProb: number | null
    medianRb: number | null
    medianDrb: number | null
    positiveDiffFraction: number | null
    astrometricScatterArcsec: number | null
    detectionsFetched: boolean
  } | null
  crossMatch: CrossMatchBundle
  evidence: ScoutEvidence
}

export function evaluateSkepticRules(input: SkepticInput): SkepticEvaluation {
  const rules: SkepticRuleResult[] = []

  const minDet = input.archive === 'NASA JPL Scout' ? 4 : 3
  const detPassed = input.detections >= minDet
  rules.push({
    id: 'detection_count',
    label: 'Detection Count',
    status: detPassed ? 'PASS' : 'FLAG',
    value: `${input.detections} obs/detections`,
    threshold: `>= ${minDet}`,
    detail: detPassed
      ? `Observed across ${input.detections} astrometric/photometric epochs (meets >= ${minDet} threshold).`
      : `Only ${input.detections} epoch(s) available (< ${minDet}); single-night or short-arc risk.`,
    evidenceUrl:
      input.archive === 'NASA JPL Scout'
        ? input.evidence.apiSummaryUrl
        : input.evidence.detectionsApiUrl || input.evidence.explorerUrl,
  })

  if (input.archive === 'ZTF / ALeRCE') {
    const rbVal = input.ztfMetrics?.medianDrb ?? input.ztfMetrics?.medianRb ?? null
    const scoreKind = input.ztfMetrics?.medianDrb !== null && input.ztfMetrics?.medianDrb !== undefined ? 'DRB' : 'RB'
    if (!input.ztfMetrics?.detectionsFetched || rbVal === null) {
      rules.push({
        id: 'real_bogus_score',
        label: 'ALeRCE Real/Bogus Score',
        status: 'NOT_RUN',
        value: 'not run / unavailable',
        threshold: 'median >= 0.50',
        detail: 'ALeRCE detections endpoint was not fetched or returned no rb/drb score.',
        evidenceUrl: input.evidence.detectionsApiUrl || input.evidence.explorerUrl,
      })
    } else {
      const rbPassed = rbVal >= 0.5
      rules.push({
        id: 'real_bogus_score',
        label: 'ALeRCE Real/Bogus Score',
        status: rbPassed ? 'PASS' : 'FLAG',
        value: `median ${scoreKind} = ${rbVal.toFixed(3)}`,
        threshold: '>= 0.500',
        detail: rbPassed
          ? `Median ALeRCE ${scoreKind} score (${rbVal.toFixed(3)}) meets >= 0.500 real-transient threshold.`
          : `Low median ${scoreKind} score (${rbVal.toFixed(3)} < 0.500); higher artifact likelihood.`,
        evidenceUrl: input.evidence.detectionsApiUrl || input.evidence.explorerUrl,
      })
    }
  } else {
    rules.push({
      id: 'real_bogus_score',
      label: 'ALeRCE Real/Bogus Score',
      status: 'N/A',
      value: 'N/A (Scout NEOCP)',
      threshold: 'ZTF alerts only',
      detail: 'NASA JPL Scout ingests MPC astrometry, not ZTF difference-image Real/Bogus stamps.',
      evidenceUrl: input.evidence.apiSummaryUrl,
    })
  }

  if (input.archive === 'NASA JPL Scout') {
    const rms = input.scoutMetrics?.rmsNArcsec ?? null
    const arc = input.scoutMetrics?.arcHours ?? null
    if (rms === null && arc === null) {
      rules.push({
        id: 'motion_arc_consistency',
        label: 'Astrometric RMS & Arc',
        status: 'NOT_RUN',
        value: 'unavailable',
        threshold: 'rmsN <= 1.50" & arc >= 0.50h',
        detail: 'Scout record did not include rmsN or arc duration.',
        evidenceUrl: input.evidence.apiSummaryUrl,
      })
    } else {
      const rmsOk = rms === null ? true : rms <= 1.5
      const arcOk = arc === null ? true : arc >= 0.5
      const ok = rmsOk && arcOk
      rules.push({
        id: 'motion_arc_consistency',
        label: 'Astrometric RMS & Arc',
        status: ok ? 'PASS' : 'FLAG',
        value: `rmsN=${rms !== null ? `${rms.toFixed(2)}"` : 'n/a'}, arc=${arc !== null ? `${arc.toFixed(2)}h` : 'n/a'}`,
        threshold: 'rmsN <= 1.50" & arc >= 0.50h',
        detail: ok
          ? 'Tracklet residuals and arc span meet consistency bounds.'
          : 'High astrometric RMS (>1.50") or ultra-short arc (<0.50h) increases ephemeris uncertainty.',
        evidenceUrl: input.evidence.apiSummaryUrl,
      })
    }
  } else {
    const scatter = input.ztfMetrics?.astrometricScatterArcsec ?? null
    const posFrac = input.ztfMetrics?.positiveDiffFraction ?? null
    if (!input.ztfMetrics?.detectionsFetched || scatter === null) {
      rules.push({
        id: 'motion_arc_consistency',
        label: 'Astrometric & Subtraction Consistency',
        status: 'NOT_RUN',
        value: 'not run / <2 epochs',
        threshold: 'scatter <= 1.00" & posDiff >= 0.50',
        detail: 'Insufficient detection epochs fetched to measure multi-epoch astrometric scatter.',
        evidenceUrl: input.evidence.detectionsApiUrl || input.evidence.explorerUrl,
      })
    } else {
      const scatterOk = scatter <= 1.0
      const posOk = posFrac === null ? true : posFrac >= 0.5
      const ok = scatterOk && posOk
      rules.push({
        id: 'motion_arc_consistency',
        label: 'Astrometric & Subtraction Consistency',
        status: ok ? 'PASS' : 'FLAG',
        value: `scatter=${scatter.toFixed(2)}"${posFrac !== null ? `, posDiff=${Math.round(posFrac * 100)}%` : ''}`,
        threshold: 'scatter <= 1.00" & posDiff >= 50%',
        detail: ok
          ? 'Detections cluster within <= 1.00" with consistent positive flux subtraction.'
          : 'Astrometric scatter > 1.00" or negative subtraction residuals detected.',
        evidenceUrl: input.evidence.detectionsApiUrl || input.evidence.explorerUrl,
      })
    }
  }

  const { simbad, gaia } = input.crossMatch
  if (simbad.status === 'not_run' || gaia.status === 'not_run') {
    const notRunNames = [
      simbad.status === 'not_run' ? `SIMBAD (${simbad.reason ?? 'not_run'})` : null,
      gaia.status === 'not_run' ? `Gaia DR3 (${gaia.reason ?? 'not_run'})` : null,
    ]
      .filter(Boolean)
      .join(', ')
    rules.push({
      id: 'catalog_coincidence',
      label: 'Known Object Within 3″ (SIMBAD & Gaia DR3)',
      status: 'NOT_RUN',
      value: `not run: ${notRunNames}`,
      threshold: '0 matches in 3.0" cone',
      detail: `Catalog cone search incomplete (${notRunNames}). Run Cross-Match on demand to verify.`,
      evidenceUrl: simbad.status === 'not_run' ? simbad.queryUrl : gaia.queryUrl,
    })
  } else if (simbad.status === 'match' || gaia.status === 'match') {
    const found: string[] = []
    if (simbad.matches[0]) found.push(`SIMBAD: ${simbad.matches[0].mainId} [${simbad.matches[0].otype}] (${simbad.matches[0].sepArcsec}")`)
    if (gaia.matches[0]) found.push(`Gaia DR3 ${gaia.matches[0].sourceId} (${gaia.matches[0].sepArcsec}")`)
    rules.push({
      id: 'catalog_coincidence',
      label: 'Known Object Within 3″ (SIMBAD & Gaia DR3)',
      status: 'FLAG',
      value: found.join(' · '),
      threshold: '0 matches in 3.0" cone',
      detail: `Coincident catalog source(s) found within 3.0": ${found.join('; ')}.`,
      evidenceUrl: simbad.matches[0] ? simbad.browserUrl : gaia.queryUrl,
    })
  } else {
    rules.push({
      id: 'catalog_coincidence',
      label: 'Known Object Within 3″ (SIMBAD & Gaia DR3)',
      status: 'PASS',
      value: '0 SIMBAD · 0 Gaia DR3',
      threshold: '0 matches in 3.0" cone',
      detail: 'Both SIMBAD and Gaia DR3 3.0" TAP cone searches completed with 0 coincident sources.',
      evidenceUrl: simbad.browserUrl,
    })
  }

  const passedCount = rules.filter((r) => r.status === 'PASS').length
  const flaggedCount = rules.filter((r) => r.status === 'FLAG').length
  const notRunCount = rules.filter((r) => r.status === 'NOT_RUN').length

  let heuristicScore = 40
  let heuristicFormula = ''
  if (input.archive === 'NASA JPL Scout') {
    const neo = input.scoutMetrics?.neoScore ?? 50
    const pha = input.scoutMetrics?.phaScore ?? 0
    const detBonus = detPassed ? 8 : -8
    const catAdj =
      simbad.status === 'match' || gaia.status === 'match'
        ? -12
        : simbad.status === 'no_match' && gaia.status === 'no_match'
          ? 6
          : 0
    heuristicScore = Math.max(0, Math.min(100, Math.round(0.65 * neo + 0.25 * pha + detBonus + catAdj)))
    heuristicFormula = `clamp(0..100, round(0.65 * neoScore(${neo}) + 0.25 * phaScore(${pha}) + detBonus(${detBonus}) + catalogAdj(${catAdj})))`
  } else {
    const rb = input.ztfMetrics?.medianDrb ?? input.ztfMetrics?.medianRb ?? 0.5
    const rfProb = input.ztfMetrics?.rfProb ?? 0.5
    const noveltyTerm = Math.round((1 - rfProb) * 35)
    const rbTerm = Math.round(rb * 35)
    const detTerm = Math.min(15, input.detections * 2)
    const catAdj =
      simbad.status === 'match' || gaia.status === 'match'
        ? -12
        : simbad.status === 'no_match' && gaia.status === 'no_match'
          ? 12
          : 0
    heuristicScore = Math.max(0, Math.min(100, 15 + noveltyTerm + rbTerm + detTerm + catAdj))
    heuristicFormula = `clamp(0..100, 15 + round((1 - rfProb(${rfProb.toFixed(2)})) * 35) + round(rb(${rb.toFixed(2)}) * 35) + min(15, ndet(${input.detections}) * 2) + catalogAdj(${catAdj}))`
  }

  const priority: 'HIGH' | 'MEDIUM' | 'LOW' =
    heuristicScore >= 75 ? 'HIGH' : heuristicScore >= 52 ? 'MEDIUM' : 'LOW'

  return {
    rules,
    passedCount,
    flaggedCount,
    notRunCount,
    heuristicScore,
    heuristicFormula,
    priority,
  }
}
