import type { ArchiveSource, CrossMatchBundle, ScoreContribution, ScoutEvidence, SimbadMatch, SkepticEvaluation, SkepticRuleResult } from './types.js'

export const RULES_VERSION = 'rules-v2.0.0-frozen'
const DRB_DEPLOYMENT_MJD = 58610 // 2019-05-07: ZTF/ALeRCE DRB model deployment

function isPersistentSimbadMatch(m: SimbadMatch, candidateId: string, iauId?: string | null): boolean {
  const otype = m.otype.trim()
  const mainIdUpper = m.mainId.toUpperCase()
  if (/^(SN|Transient|Candidate_SN|Supernova)/i.test(otype)) return false
  if (mainIdUpper.includes(candidateId.toUpperCase())) return false
  if (iauId && mainIdUpper.includes(iauId.toUpperCase())) return false
  return true
}

export interface SkepticInput {
  id: string; iauId?: string | null; archive: ArchiveSource; detections: number
  apparentMagnitude: number | null; apparentMagnitudeBand: string | null
  isFirstAlertVariant?: boolean; alertMjd?: number | null
  scoutMetrics: { arcHours: number | null; rmsNArcsec: number | null; neoScore: number | null; phaScore: number | null; uncP1Arcmin: number | null } | null
  ztfMetrics: {
    rfClass: string | null; rfProb: number | null; medianRb: number | null; medianDrb: number | null
    positiveDiffFraction: number | null; astrometricScatterArcsec: number | null; detectionsFetched: boolean
    ssDistArcsec: number | null; ssName: string | null; ssMag: number | null
  } | null
  crossMatch: CrossMatchBundle; evidence: ScoutEvidence
}

export function evaluateSkepticRules(input: SkepticInput): SkepticEvaluation {
  const rules: SkepticRuleResult[] = []
  const limitingMag = input.archive === 'NASA JPL Scout' ? 20.5 : 21.0
  const isLongLivedVariable = input.archive === 'ZTF / ALeRCE' && input.detections >= 15

  const minDet = input.archive === 'NASA JPL Scout' ? 4 : 3
  const detPassed = input.detections >= minDet
  if (input.isFirstAlertVariant) {
    rules.push({
      id: 'detection_count', label: 'Detection Count (t0 informational)', status: 'N/A',
      value: `${input.detections} det (t0)`, threshold: 'Deferred to Variant B (t0+72h)',
      detail: 'Single-epoch alerts are not penalized in Variant A (first-alert t0).',
      evidenceUrl: input.evidence.detectionsApiUrl || input.evidence.explorerUrl,
    })
  } else {
    rules.push({
      id: 'detection_count', label: 'Detection Count', status: detPassed ? 'PASS' : 'FLAG',
      value: `${input.detections} obs/dets${isLongLivedVariable ? ' (long-lived variable)' : ''}`,
      threshold: `>= ${minDet} (new transient < 15)`,
      detail: isLongLivedVariable ? `Long-lived variable (${input.detections} dets >= 15).` : detPassed ? `Meets >= ${minDet} epochs.` : `Only ${input.detections} epoch(s).`,
      evidenceUrl: input.archive === 'NASA JPL Scout' ? input.evidence.apiSummaryUrl : input.evidence.detectionsApiUrl || input.evidence.explorerUrl,
    })
  }

  let effectiveRb: number | null = null
  let rbFieldUsed: 'DRB' | 'RB' | 'NONE' = 'NONE'
  let rbThresholdUsed: number | null = null
  let drbSelectionReason = 'N/A (Scout NEOCP)'

  if (input.archive === 'ZTF / ALeRCE') {
    const drbVal = input.ztfMetrics?.medianDrb ?? null
    const rbVal = input.ztfMetrics?.medianRb ?? null
    const isPreDrbEpoch = input.alertMjd !== null && input.alertMjd !== undefined && input.alertMjd < DRB_DEPLOYMENT_MJD

    if (!input.ztfMetrics?.detectionsFetched || (drbVal === null && rbVal === null)) {
      drbSelectionReason = 'Detections not fetched or both DRB and RB absent/null'
      rules.push({
        id: 'real_bogus_score', label: 'ALeRCE Real/Bogus (DRB >= 0.50 | RB >= 0.30)', status: 'NOT_RUN',
        value: 'not run / unavailable', threshold: 'DRB >= 0.50 or RB >= 0.30',
        detail: drbSelectionReason, evidenceUrl: input.evidence.detectionsApiUrl || input.evidence.explorerUrl,
      })
    } else if (drbVal !== null && !(isPreDrbEpoch && drbVal === 0 && rbVal !== null)) {
      effectiveRb = drbVal; rbFieldUsed = 'DRB'; rbThresholdUsed = 0.5
      drbSelectionReason = isPreDrbEpoch ? 'DRB present (non-zero) despite pre-2019-05-07 MJD' : `DRB present on detection (MJD >= ${DRB_DEPLOYMENT_MJD})`
      rules.push({
        id: 'real_bogus_score', label: 'ALeRCE DRB Real/Bogus', status: effectiveRb >= 0.5 ? 'PASS' : 'FLAG',
        value: `DRB = ${effectiveRb.toFixed(4)}`, threshold: '>= 0.50',
        detail: `${drbSelectionReason}. DRB=${effectiveRb.toFixed(4)}.`,
        evidenceUrl: input.evidence.detectionsApiUrl || input.evidence.explorerUrl,
      })
    } else if (rbVal !== null) {
      effectiveRb = rbVal; rbFieldUsed = 'RB'; rbThresholdUsed = 0.3
      drbSelectionReason = drbVal === null ? 'DRB null/absent; fell back to legacy RB' : `Alert MJD ${input.alertMjd?.toFixed(1)} < ${DRB_DEPLOYMENT_MJD} (pre-DRB sentinel 0); selected RB`
      rules.push({
        id: 'real_bogus_score', label: 'ALeRCE RB Real/Bogus', status: effectiveRb >= 0.3 ? 'PASS' : 'FLAG',
        value: `RB = ${effectiveRb.toFixed(4)}`, threshold: '>= 0.30',
        detail: `${drbSelectionReason}. RB=${effectiveRb.toFixed(4)}.`,
        evidenceUrl: input.evidence.detectionsApiUrl || input.evidence.explorerUrl,
      })
    }
  } else {
    rules.push({
      id: 'real_bogus_score', label: 'ALeRCE Real/Bogus Score', status: 'N/A', value: 'N/A (Scout NEOCP)',
      threshold: 'ZTF alerts only', detail: 'Scout ingests MPC astrometry, not ZTF stamps.', evidenceUrl: input.evidence.apiSummaryUrl,
    })
  }

  if (input.archive === 'NASA JPL Scout') {
    const rms = input.scoutMetrics?.rmsNArcsec ?? null; const arc = input.scoutMetrics?.arcHours ?? null
    if (rms === null && arc === null) {
      rules.push({ id: 'motion_arc_consistency', label: 'Astrometric RMS & Arc', status: 'NOT_RUN', value: 'unavailable', threshold: 'rmsN <= 1.50" & arc >= 0.50h', detail: 'No rmsN/arc returned.', evidenceUrl: input.evidence.apiSummaryUrl })
    } else {
      const ok = (rms === null || rms <= 1.5) && (arc === null || arc >= 0.5)
      rules.push({ id: 'motion_arc_consistency', label: 'Astrometric RMS & Arc', status: ok ? 'PASS' : 'FLAG', value: `rmsN=${rms !== null ? `${rms.toFixed(2)}"` : 'n/a'}, arc=${arc !== null ? `${arc.toFixed(2)}h` : 'n/a'}`, threshold: 'rmsN <= 1.50" & arc >= 0.50h', detail: ok ? 'Residuals within bounds.' : 'High RMS or ultra-short arc.', evidenceUrl: input.evidence.apiSummaryUrl })
    }
  } else {
    const scatter = input.ztfMetrics?.astrometricScatterArcsec ?? null; const posFrac = input.ztfMetrics?.positiveDiffFraction ?? null
    if (!input.ztfMetrics?.detectionsFetched || scatter === null) {
      rules.push({ id: 'motion_arc_consistency', label: 'Astrometric & Subtraction Consistency', status: input.isFirstAlertVariant ? 'N/A' : 'NOT_RUN', value: input.isFirstAlertVariant ? 'N/A (1 det at t0)' : 'not run / <2 epochs', threshold: 'scatter <= 1.00" & posDiff >= 0.50', detail: 'Requires >= 2 detection epochs.', evidenceUrl: input.evidence.detectionsApiUrl || input.evidence.explorerUrl })
    } else {
      const ok = scatter <= 1.0 && (posFrac === null || posFrac >= 0.5)
      rules.push({ id: 'motion_arc_consistency', label: 'Astrometric & Subtraction Consistency', status: ok ? 'PASS' : 'FLAG', value: `scatter=${scatter.toFixed(2)}"${posFrac !== null ? `, posDiff=${Math.round(posFrac * 100)}%` : ''}`, threshold: 'scatter <= 1.00" & posDiff >= 50%', detail: ok ? 'Cluster <= 1.00" with positive flux.' : 'Scatter > 1.00" or negative residual.', evidenceUrl: input.evidence.detectionsApiUrl || input.evidence.explorerUrl })
    }
  }

  const { simbad, gaia, skybot } = input.crossMatch
  const persistentSimbadMatches = simbad.matches.filter((m) => isPersistentSimbadMatch(m, input.id, input.iauId))
  const ignoredTransientMatches = simbad.matches.filter((m) => !isPersistentSimbadMatch(m, input.id, input.iauId))
  const hasRejectableMatch = persistentSimbadMatches.length > 0 || gaia.status === 'match'

  if (input.archive === 'NASA JPL Scout' || simbad.status === 'not_applicable' || gaia.status === 'not_applicable') {
    rules.push({ id: 'catalog_coincidence', label: 'Persistent Star/AGN Check (SIMBAD & Gaia DR3)', status: 'N/A', value: 'N/A (moving NEOCP object)', threshold: 'Stationary transients only', detail: 'Moving tracklets do not match background stars.', evidenceUrl: input.evidence.explorerUrl })
  } else if (hasRejectableMatch) {
    const found: string[] = []
    if (persistentSimbadMatches[0]) found.push(`SIMBAD: ${persistentSimbadMatches[0].mainId} [${persistentSimbadMatches[0].otype}] (${persistentSimbadMatches[0].sepArcsec}")`)
    if (gaia.matches[0]) found.push(`Gaia DR3 ${gaia.matches[0].sourceId} (${gaia.matches[0].sepArcsec}")`)
    rules.push({ id: 'catalog_coincidence', label: 'Persistent Star/AGN Check (SIMBAD & Gaia DR3)', status: 'FLAG', value: found.join(' · '), threshold: '0 persistent stars/galaxies/AGN in 3.0"', detail: `Coincident persistent source(s): ${found.join('; ')}.`, evidenceUrl: persistentSimbadMatches[0] ? simbad.browserUrl : gaia.queryUrl })
  } else if (simbad.status === 'not_run' || gaia.status === 'not_run') {
    const notRunNames = [simbad.status === 'not_run' ? `SIMBAD (${simbad.reason ?? 'not_run'})` : null, gaia.status === 'not_run' ? `Gaia DR3 (${gaia.reason ?? 'not_run'})` : null].filter(Boolean).join(', ')
    rules.push({ id: 'catalog_coincidence', label: 'Persistent Star/AGN Check (SIMBAD & Gaia DR3)', status: 'NOT_RUN', value: ignoredTransientMatches[0] ? `SIMBAD transient [${ignoredTransientMatches[0].otype}] ignored; ${notRunNames}` : `not run: ${notRunNames}`, threshold: '0 persistent stars/galaxies/AGN in 3.0"', detail: `Incomplete (${notRunNames}).`, evidenceUrl: simbad.status === 'not_run' ? simbad.queryUrl : gaia.queryUrl })
  } else {
    rules.push({ id: 'catalog_coincidence', label: 'Persistent Star/AGN Check (SIMBAD & Gaia DR3)', status: 'PASS', value: ignoredTransientMatches[0] ? `0 persistent (ignored [${ignoredTransientMatches[0].otype}]) · 0 Gaia` : '0 SIMBAD persistent · 0 Gaia DR3', threshold: '0 persistent stars/galaxies/AGN in 3.0"', detail: '0 persistent matches in SIMBAD & Gaia DR3 (3.0").', evidenceUrl: simbad.browserUrl })
  }

  if (input.archive === 'NASA JPL Scout') {
    rules.push({ id: 'solar_system_match', label: 'Known Solar System Object (ALeRCE t0 MPC + SkyBoT)', status: 'N/A', value: 'N/A (NEOCP unconfirmed)', threshold: 'ZTF alerts only', detail: 'Already unconfirmed MPC NEOCP tracklet.', evidenceUrl: input.evidence.explorerUrl })
  } else {
    const ssDist = input.ztfMetrics?.ssDistArcsec ?? null; const ssName = input.ztfMetrics?.ssName ?? null; const ssMag = input.ztfMetrics?.ssMag ?? null
    const alerceHasSso = ssDist !== null && ssDist >= 0 && ssDist <= 30 && ssName && ssName !== 'null'
    const skybotHasSso = skybot.status === 'match'
    const ssInfo = `t0 ssdistnr=${ssDist ?? 'none'}${ssMag != null ? `, ssmagnr=${ssMag}` : ''}${ssName ? `, ssnamenr=${ssName}` : ''}`
    if (alerceHasSso || skybotHasSso) {
      const parts: string[] = []
      if (alerceHasSso) parts.push(`ALeRCE MPC: ${ssName} (${ssDist.toFixed(2)}", mag=${ssMag ?? 'n/a'})`)
      if (skybotHasSso && skybot.matches[0]) parts.push(`SkyBoT: ${skybot.matches[0].name} (${skybot.matches[0].sepArcsec}")`)
      rules.push({ id: 'solar_system_match', label: 'Known Solar System Object (ALeRCE t0 MPC + SkyBoT)', status: 'FLAG', value: parts.join(' · '), threshold: 'No known SSO in 30"', detail: `${ssInfo} | ${parts.join('; ')}`, evidenceUrl: skybot.queryUrl })
    } else if (skybot.status === 'not_run' && !input.ztfMetrics?.detectionsFetched) {
      rules.push({ id: 'solar_system_match', label: 'Known Solar System Object (ALeRCE t0 MPC + SkyBoT)', status: 'NOT_RUN', value: `not run (${skybot.reason ?? 'skybot_not_run'})`, threshold: 'No known SSO in 30"', detail: 'Could not verify SSO match.', evidenceUrl: skybot.queryUrl })
    } else {
      rules.push({ id: 'solar_system_match', label: 'Known Solar System Object (ALeRCE t0 MPC + SkyBoT)', status: 'PASS', value: `${ssInfo} · ${skybot.status === 'no_match' ? 'SkyBoT 30": 0' : `SkyBoT: ${skybot.reason ?? 'not_run'}`}`, threshold: 'No known SSO in 30"', detail: 'No known asteroid matched.', evidenceUrl: skybot.queryUrl })
    }
  }

  const mag = input.apparentMagnitude; const bandLabel = input.apparentMagnitudeBand || 'mag'
  if (mag === null) {
    rules.push({ id: 'magnitude_plausibility', label: `Apparent Magnitude & Limit (${bandLabel} <= ${limitingMag})`, status: 'NOT_RUN', value: 'magnitude unavailable', threshold: `<= ${limitingMag} mag`, detail: 'No apparent magnitude returned.', evidenceUrl: input.evidence.apiSummaryUrl })
  } else if (mag > 22 && input.detections >= 10) {
    rules.push({ id: 'magnitude_plausibility', label: `Apparent Magnitude & Limit (${bandLabel} <= ${limitingMag})`, status: 'FLAG', value: `${bandLabel}=${mag.toFixed(1)} with ${input.detections} obs`, threshold: `<= ${limitingMag} mag`, detail: `Predicted V=${mag.toFixed(1)} too faint/implausible with ${input.detections} obs.`, evidenceUrl: input.evidence.apiEphemerisUrl || input.evidence.apiSummaryUrl })
  } else if (mag > limitingMag) {
    rules.push({ id: 'magnitude_plausibility', label: `Apparent Magnitude & Limit (${bandLabel} <= ${limitingMag})`, status: 'FLAG', value: `${bandLabel}=${mag.toFixed(2)} mag`, threshold: `<= ${limitingMag} mag`, detail: `Fainter than ${limitingMag} mag threshold.`, evidenceUrl: input.evidence.apiSummaryUrl })
  } else {
    rules.push({ id: 'magnitude_plausibility', label: `Apparent Magnitude & Limit (${bandLabel} <= ${limitingMag})`, status: 'PASS', value: `${bandLabel}=${mag.toFixed(2)} mag`, threshold: `<= ${limitingMag} mag`, detail: `Within <= ${limitingMag} mag limit.`, evidenceUrl: input.evidence.apiSummaryUrl })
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
    const neo = input.scoutMetrics?.neoScore ?? 50; const pha = input.scoutMetrics?.phaScore ?? 0
    const detBonus = detPassed ? 8 : -8; const neoPts = Math.round(0.65 * neo); const phaPts = Math.round(0.20 * pha)
    scoreBreakdown.push({ label: `NEO (${neo}%) × 0.65`, points: neoPts }, { label: `PHA (${pha}%) × 0.20`, points: phaPts }, { label: `Detections (${input.detections})`, points: detBonus }, { label: `Mag (${mag ?? 'n/a'})`, points: magAdj })
    heuristicScore = Math.max(0, Math.min(100, neoPts + phaPts + detBonus + magAdj))
    heuristicFormula = `clamp(0..100, ${neoPts} + ${phaPts} + ${detBonus} + ${magAdj})`
  } else {
    const rb = effectiveRb ?? 0.5; const rfProb = input.ztfMetrics?.rfProb
    const noveltyTerm = rfProb !== null && rfProb !== undefined ? Math.round((1 - rfProb) * 30) : 22
    const rbTerm = Math.round(rb * 30)
    const detTerm = input.isFirstAlertVariant ? 0 : isLongLivedVariable ? 4 : Math.min(15, input.detections * 2)
    const catAdj = hasRejectableMatch ? -14 : (simbad.status === 'no_match' || ignoredTransientMatches.length > 0) && gaia.status === 'no_match' ? 10 : 0
    scoreBreakdown.push({ label: 'Base ZTF', points: 10 }, { label: rfProb !== null && rfProb !== undefined ? 'Novelty' : 'Early alert (no LC)', points: noveltyTerm }, { label: `${rbFieldUsed !== 'NONE' ? rbFieldUsed : 'RB'} (${rb.toFixed(2)}) × 30`, points: rbTerm }, { label: input.isFirstAlertVariant ? 'Detections (t0 neutral)' : isLongLivedVariable ? 'Long-lived var' : `Detections (${input.detections})`, points: detTerm }, { label: 'Persistent catalog', points: catAdj }, { label: `Mag (${mag ?? 'n/a'})`, points: magAdj })
    heuristicScore = Math.max(0, Math.min(100, 10 + noveltyTerm + rbTerm + detTerm + catAdj + magAdj))
    heuristicFormula = `clamp(0..100, 10 + ${noveltyTerm} + ${rbTerm} + ${detTerm} + ${catAdj} + ${magAdj})`
  }

  return {
    rulesVersion: RULES_VERSION, rules, passedCount, flaggedCount, notRunCount, notApplicableCount,
    heuristicScore, heuristicFormula, scoreBreakdown, rbFieldUsed, rbThresholdUsed, drbSelectionReason, isLongLivedVariable,
    priority: heuristicScore >= 75 ? 'HIGH' : heuristicScore >= 52 ? 'MEDIUM' : 'LOW',
  }
}
