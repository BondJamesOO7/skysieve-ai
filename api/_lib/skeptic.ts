import type {
  ArchiveSource,
  CrossMatchBundle,
  ScoreContribution,
  ScoutEvidence,
  SimbadMatch,
  SkepticEvaluation,
  SkepticRuleResult,
} from './types.js'

function isPersistentSimbadMatch(m: SimbadMatch, candidateId: string, iauId?: string | null): boolean {
  const otype = m.otype.trim()
  const mainIdUpper = m.mainId.toUpperCase()
  const cidUpper = candidateId.toUpperCase()
  const iauUpper = iauId ? iauId.toUpperCase() : null

  // Never reject on transient / supernova types or matches referencing the object's own ZTF/TNS ID
  if (/^(SN|Transient|Candidate_SN|Supernova)/i.test(otype)) return false
  if (mainIdUpper.includes(cidUpper)) return false
  if (iauUpper && mainIdUpper.includes(iauUpper)) return false

  // Persistent astrophysical sources: stars, variables, CVs, galaxies, AGN/QSO, HII, PN, clusters
  return true
}

export interface SkepticInput {
  id: string
  iauId?: string | null
  archive: ArchiveSource
  detections: number
  apparentMagnitude: number | null
  apparentMagnitudeBand: string | null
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
    ssDistArcsec: number | null
    ssName: string | null
    ssMag: number | null
  } | null
  crossMatch: CrossMatchBundle
  evidence: ScoutEvidence
}

export function evaluateSkepticRules(input: SkepticInput): SkepticEvaluation {
  const rules: SkepticRuleResult[] = []
  const limitingMag = input.archive === 'NASA JPL Scout' ? 20.5 : 21.0
  const isLongLivedVariable = input.archive === 'ZTF / ALeRCE' && input.detections >= 15

  // Rule 1: Detection count + long-lived variable flag
  const minDet = input.archive === 'NASA JPL Scout' ? 4 : 3
  const detPassed = input.detections >= minDet
  rules.push({
    id: 'detection_count',
    label: 'Detection Count',
    status: detPassed ? 'PASS' : 'FLAG',
    value: `${input.detections} obs/dets${isLongLivedVariable ? ' (long-lived variable)' : ''}`,
    threshold: `>= ${minDet} (new transient < 15)`,
    detail: isLongLivedVariable
      ? `Long-lived variable (${input.detections} detections >= 15), not a newly discovered transient.`
      : detPassed
        ? `Observed across ${input.detections} epochs (meets >= ${minDet} threshold).`
        : `Only ${input.detections} epoch(s) available (< ${minDet}); single-epoch alert.`,
    evidenceUrl:
      input.archive === 'NASA JPL Scout'
        ? input.evidence.apiSummaryUrl
        : input.evidence.detectionsApiUrl || input.evidence.explorerUrl,
  })

  // Rule 2: Separate thresholds for DRB (>= 0.50) vs legacy RB (>= 0.30)
  let effectiveRb: number | null = null
  let rbFieldUsed: 'DRB' | 'RB' | 'NONE' = 'NONE'
  let rbThresholdUsed: number | null = null

  if (input.archive === 'ZTF / ALeRCE') {
    const drbVal = input.ztfMetrics?.medianDrb
    const rbRaw = input.ztfMetrics?.medianRb
    const useDrb = drbVal !== null && drbVal !== undefined && (drbVal > 0 || rbRaw === null || rbRaw === undefined)
    effectiveRb = useDrb ? drbVal! : (rbRaw ?? null)

    if (!input.ztfMetrics?.detectionsFetched || effectiveRb === null) {
      rules.push({
        id: 'real_bogus_score',
        label: 'ALeRCE Real/Bogus (DRB >= 0.50 | RB >= 0.30)',
        status: 'NOT_RUN',
        value: 'not run / unavailable',
        threshold: 'DRB >= 0.50 or legacy RB >= 0.30',
        detail: 'ALeRCE detections endpoint was not fetched or returned no rb/drb score.',
        evidenceUrl: input.evidence.detectionsApiUrl || input.evidence.explorerUrl,
      })
    } else {
      rbFieldUsed = useDrb ? 'DRB' : 'RB'
      rbThresholdUsed = useDrb ? 0.5 : 0.3
      const rbPassed = effectiveRb >= rbThresholdUsed
      rules.push({
        id: 'real_bogus_score',
        label: `ALeRCE ${rbFieldUsed} Real/Bogus`,
        status: rbPassed ? 'PASS' : 'FLAG',
        value: `${rbFieldUsed} = ${effectiveRb.toFixed(3)}`,
        threshold: `>= ${rbThresholdUsed.toFixed(2)}`,
        detail: rbPassed
          ? `ZTF ${rbFieldUsed} (${effectiveRb.toFixed(3)}) meets ${rbFieldUsed} >= ${rbThresholdUsed.toFixed(2)} threshold.`
          : `Low ${rbFieldUsed} (${effectiveRb.toFixed(3)} < ${rbThresholdUsed.toFixed(2)}); higher artifact likelihood.`,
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

  // Rule 3: Motion / astrometric consistency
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

  // Rule 4: Persistent known-object coincidence (SIMBAD persistent types only + Gaia DR3)
  const { simbad, gaia, skybot } = input.crossMatch
  const persistentSimbadMatches = simbad.matches.filter((m) => isPersistentSimbadMatch(m, input.id, input.iauId))
  const ignoredTransientMatches = simbad.matches.filter((m) => !isPersistentSimbadMatch(m, input.id, input.iauId))
  const hasRejectableMatch = persistentSimbadMatches.length > 0 || gaia.status === 'match'

  if (input.archive === 'NASA JPL Scout' || simbad.status === 'not_applicable' || gaia.status === 'not_applicable') {
    rules.push({
      id: 'catalog_coincidence',
      label: 'Persistent Star/AGN Check (SIMBAD & Gaia DR3)',
      status: 'N/A',
      value: 'N/A (moving NEOCP object)',
      threshold: 'Stationary transients only',
      detail: 'Not applicable: moving Solar System tracklets do not match stationary background star catalogs.',
      evidenceUrl: input.evidence.explorerUrl,
    })
  } else if (hasRejectableMatch) {
    const found: string[] = []
    if (persistentSimbadMatches[0]) {
      found.push(`SIMBAD: ${persistentSimbadMatches[0].mainId} [${persistentSimbadMatches[0].otype}] (${persistentSimbadMatches[0].sepArcsec}")`)
    }
    if (gaia.matches[0]) found.push(`Gaia DR3 ${gaia.matches[0].sourceId} (${gaia.matches[0].sepArcsec}")`)
    rules.push({
      id: 'catalog_coincidence',
      label: 'Persistent Star/AGN Check (SIMBAD & Gaia DR3)',
      status: 'FLAG',
      value: found.join(' · '),
      threshold: '0 persistent stars/galaxies/AGN in 3.0"',
      detail: `Coincident persistent catalog source(s) within 3.0": ${found.join('; ')}.`,
      evidenceUrl: persistentSimbadMatches[0] ? simbad.browserUrl : gaia.queryUrl,
    })
  } else if (simbad.status === 'not_run' || gaia.status === 'not_run') {
    const notRunNames = [
      simbad.status === 'not_run' ? `SIMBAD (${simbad.reason ?? 'not_run'})` : null,
      gaia.status === 'not_run' ? `Gaia DR3 (${gaia.reason ?? 'not_run'})` : null,
    ]
      .filter(Boolean)
      .join(', ')
    rules.push({
      id: 'catalog_coincidence',
      label: 'Persistent Star/AGN Check (SIMBAD & Gaia DR3)',
      status: 'NOT_RUN',
      value: ignoredTransientMatches[0]
        ? `SIMBAD transient [${ignoredTransientMatches[0].otype}] ignored; ${notRunNames}`
        : `not run: ${notRunNames}`,
      threshold: '0 persistent stars/galaxies/AGN in 3.0"',
      detail: `Catalog cone search incomplete (${notRunNames}).`,
      evidenceUrl: simbad.status === 'not_run' ? simbad.queryUrl : gaia.queryUrl,
    })
  } else {
    rules.push({
      id: 'catalog_coincidence',
      label: 'Persistent Star/AGN Check (SIMBAD & Gaia DR3)',
      status: 'PASS',
      value: ignoredTransientMatches[0]
        ? `0 persistent (ignored [${ignoredTransientMatches[0].otype}]) · 0 Gaia`
        : '0 SIMBAD persistent · 0 Gaia DR3',
      threshold: '0 persistent stars/galaxies/AGN in 3.0"',
      detail: 'SIMBAD (persistent types only) and Gaia DR3 3.0" cone searches completed with 0 coincident persistent sources.',
      evidenceUrl: simbad.browserUrl,
    })
  }

  // Rule 5: Known Solar System object check
  if (input.archive === 'NASA JPL Scout') {
    rules.push({
      id: 'solar_system_match',
      label: 'Known Solar System Object (ALeRCE MPC + SkyBoT)',
      status: 'N/A',
      value: 'N/A (NEOCP unconfirmed)',
      threshold: 'ZTF alerts only',
      detail: 'Scout tracklets are already unconfirmed MPC NEOCP objects.',
      evidenceUrl: input.evidence.explorerUrl,
    })
  } else {
    const ssDist = input.ztfMetrics?.ssDistArcsec ?? null
    const ssName = input.ztfMetrics?.ssName ?? null
    const alerceHasSso = ssDist !== null && ssDist >= 0 && ssDist <= 30 && ssName && ssName !== 'null'
    const skybotHasSso = skybot.status === 'match'

    if (alerceHasSso || skybotHasSso) {
      const parts: string[] = []
      if (alerceHasSso) parts.push(`ALeRCE MPC: ${ssName} (${ssDist.toFixed(2)}")`)
      if (skybotHasSso && skybot.matches[0]) parts.push(`SkyBoT: ${skybot.matches[0].name} (${skybot.matches[0].sepArcsec}")`)
      rules.push({
        id: 'solar_system_match',
        label: 'Known Solar System Object (ALeRCE MPC + SkyBoT)',
        status: 'FLAG',
        value: parts.join(' · '),
        threshold: 'No known SSO in 30"',
        detail: `Likely known Solar System body: ${parts.join('; ')}.`,
        evidenceUrl: skybot.queryUrl,
      })
    } else if (skybot.status === 'not_run' && !input.ztfMetrics?.detectionsFetched) {
      rules.push({
        id: 'solar_system_match',
        label: 'Known Solar System Object (ALeRCE MPC + SkyBoT)',
        status: 'NOT_RUN',
        value: `not run (${skybot.reason ?? 'skybot_not_run'})`,
        threshold: 'No known SSO in 30"',
        detail: 'Neither ALeRCE MPC ssdistnr nor SkyBoT could be verified.',
        evidenceUrl: skybot.queryUrl,
      })
    } else {
      const alerceText = input.ztfMetrics?.detectionsFetched ? 'ALeRCE MPC: none' : 'ALeRCE MPC: n/a'
      const skybotText = skybot.status === 'no_match' ? 'SkyBoT 30": 0' : `SkyBoT: ${skybot.reason ?? 'not_run'}`
      rules.push({
        id: 'solar_system_match',
        label: 'Known Solar System Object (ALeRCE MPC + SkyBoT)',
        status: 'PASS',
        value: `${alerceText} · ${skybotText}`,
        threshold: 'No known SSO in 30"',
        detail: 'No known Solar System asteroid matched in ALeRCE MPC cross-match or SkyBoT.',
        evidenceUrl: skybot.queryUrl,
      })
    }
  }

  // Rule 6: Apparent magnitude & plausibility check
  const mag = input.apparentMagnitude
  const bandLabel = input.apparentMagnitudeBand || 'mag'
  if (mag === null) {
    rules.push({
      id: 'magnitude_plausibility',
      label: `Apparent Magnitude & Limit (${bandLabel} <= ${limitingMag})`,
      status: 'NOT_RUN',
      value: 'magnitude unavailable',
      threshold: `<= ${limitingMag} mag`,
      detail: 'No apparent magnitude returned by upstream feed.',
      evidenceUrl: input.evidence.apiSummaryUrl,
    })
  } else if (mag > 22 && input.detections >= 10) {
    rules.push({
      id: 'magnitude_plausibility',
      label: `Apparent Magnitude & Limit (${bandLabel} <= ${limitingMag})`,
      status: 'FLAG',
      value: `${bandLabel}=${mag.toFixed(1)} with ${input.detections} obs`,
      threshold: `<= ${limitingMag} mag (implausible > 22 with >=10 obs)`,
      detail: `Predicted current V=${mag.toFixed(1)} is too faint for typical follow-up and implausible to sustain across ${input.detections} obs.`,
      evidenceUrl: input.evidence.apiEphemerisUrl || input.evidence.apiSummaryUrl,
    })
  } else if (mag > limitingMag) {
    rules.push({
      id: 'magnitude_plausibility',
      label: `Apparent Magnitude & Limit (${bandLabel} <= ${limitingMag})`,
      status: 'FLAG',
      value: `${bandLabel}=${mag.toFixed(2)} mag`,
      threshold: `<= ${limitingMag} mag`,
      detail: `Fainter than ${limitingMag} mag limiting threshold; requires larger aperture telescope.`,
      evidenceUrl: input.evidence.apiSummaryUrl,
    })
  } else {
    rules.push({
      id: 'magnitude_plausibility',
      label: `Apparent Magnitude & Limit (${bandLabel} <= ${limitingMag})`,
      status: 'PASS',
      value: `${bandLabel}=${mag.toFixed(2)} mag`,
      threshold: `<= ${limitingMag} mag`,
      detail: `Within <= ${limitingMag} mag observable range.`,
      evidenceUrl: input.evidence.apiSummaryUrl,
    })
  }

  const passedCount = rules.filter((r) => r.status === 'PASS').length
  const flaggedCount = rules.filter((r) => r.status === 'FLAG').length
  const notRunCount = rules.filter((r) => r.status === 'NOT_RUN').length
  const notApplicableCount = rules.filter((r) => r.status === 'N/A').length

  const magAdj = mag === null ? 0 : mag <= limitingMag ? 8 : mag <= 22 ? 0 : -22
  const scoreBreakdown: ScoreContribution[] = []
  let heuristicScore = 40
  let heuristicFormula = ''

  if (input.archive === 'NASA JPL Scout') {
    const neo = input.scoutMetrics?.neoScore ?? 50
    const pha = input.scoutMetrics?.phaScore ?? 0
    const detBonus = detPassed ? 8 : -8
    const neoPts = Math.round(0.65 * neo)
    const phaPts = Math.round(0.20 * pha)
    scoreBreakdown.push(
      { label: `NEO score (${neo}%) × 0.65`, points: neoPts },
      { label: `PHA score (${pha}%) × 0.20`, points: phaPts },
      { label: `Detections (${input.detections})`, points: detBonus },
      { label: `Apparent mag (${mag ?? 'n/a'})`, points: magAdj },
    )
    heuristicScore = Math.max(0, Math.min(100, neoPts + phaPts + detBonus + magAdj))
    heuristicFormula = `clamp(0..100, ${neoPts} + ${phaPts} + ${detBonus} + ${magAdj})`
  } else {
    const rb = effectiveRb ?? 0.5
    const rfProb = input.ztfMetrics?.rfProb
    const noveltyTerm = rfProb !== null && rfProb !== undefined ? Math.round((1 - rfProb) * 30) : 22
    const rbTerm = Math.round(rb * 30)
    const detTerm = isLongLivedVariable ? 4 : Math.min(15, input.detections * 2)
    const catAdj = hasRejectableMatch
      ? -14
      : (simbad.status === 'no_match' || ignoredTransientMatches.length > 0) && gaia.status === 'no_match'
        ? 10
        : 0
    scoreBreakdown.push(
      { label: 'Base ZTF alert', points: 10 },
      { label: rfProb !== null && rfProb !== undefined ? `Novelty (1 - ${rfProb.toFixed(2)}) × 30` : 'Early alert (no LC class)', points: noveltyTerm },
      { label: `${rbFieldUsed !== 'NONE' ? rbFieldUsed : 'RB'} (${rb.toFixed(2)}) × 30`, points: rbTerm },
      { label: isLongLivedVariable ? 'Long-lived variable penalty' : `Detections (${input.detections})`, points: detTerm },
      { label: 'Persistent catalog check', points: catAdj },
      { label: `Apparent mag (${mag ?? 'n/a'})`, points: magAdj },
    )
    heuristicScore = Math.max(0, Math.min(100, 10 + noveltyTerm + rbTerm + detTerm + catAdj + magAdj))
    heuristicFormula = `clamp(0..100, 10 + ${noveltyTerm} + ${rbTerm} + ${detTerm} + ${catAdj} + ${magAdj})`
  }

  const priority: 'HIGH' | 'MEDIUM' | 'LOW' =
    heuristicScore >= 75 ? 'HIGH' : heuristicScore >= 52 ? 'MEDIUM' : 'LOW'

  return {
    rules,
    passedCount,
    flaggedCount,
    notRunCount,
    notApplicableCount,
    heuristicScore,
    heuristicFormula,
    scoreBreakdown,
    rbFieldUsed,
    rbThresholdUsed,
    isLongLivedVariable,
    priority,
  }
}
