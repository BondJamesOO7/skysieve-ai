export type ArchiveSource = 'ZTF / ALeRCE' | 'NASA JPL Scout'

export type CatalogQueryStatus = 'match' | 'no_match' | 'not_run' | 'not_applicable'

export interface QueryAttemptLog {
  url: string
  httpStatus: number | null
  detail: string
}

export interface SimbadMatch {
  mainId: string
  otype: string
  ra: number
  dec: number
  sepArcsec: number
}

export interface GaiaMatch {
  sourceId: string
  ra: number
  dec: number
  photGMeanMag: number | null
  parallax: number | null
  pmra: number | null
  pmdec: number | null
  sepArcsec: number
}

export interface SkybotMatch {
  name: string
  className: string
  mv: number | null
  errArcsec: number | null
  sepArcsec: number
}

export interface CatalogQueryResult<TMatch> {
  catalog: 'SIMBAD' | 'Gaia DR3' | 'SkyBoT'
  status: CatalogQueryStatus
  reason?: string
  radiusArcsec: number
  queryUrl: string
  browserUrl: string
  queriedAtUtc: string | null
  matchCount: number
  matches: TMatch[]
  rawSummary: string
  attempts: QueryAttemptLog[]
}

export interface CrossMatchBundle {
  simbad: CatalogQueryResult<SimbadMatch>
  gaia: CatalogQueryResult<GaiaMatch>
  skybot: CatalogQueryResult<SkybotMatch>
}

export interface LightCurvePoint {
  mjd: number
  magpsf: number
  sigmapsf: number | null
  band: 'g' | 'r' | 'i' | 'unknown'
  rb: number | null
  drb: number | null
  isdiffpos: number | null
}

export interface MotionTelemetry {
  available: boolean
  basis: 'jpl_scout_ephemeris_median' | 'jpl_scout_rate_only' | 'ztf_detection_scatter' | 'unavailable'
  posRateArcsecMin: number | null
  paDeg: number | null
  dRaArcsecMin: number | null
  dDecArcsecMin: number | null
  note: string
}

export type SkepticRuleStatus = 'PASS' | 'FLAG' | 'NOT_RUN' | 'N/A'

export interface SkepticRuleResult {
  id:
    | 'detection_count'
    | 'real_bogus_score'
    | 'motion_arc_consistency'
    | 'catalog_coincidence'
    | 'solar_system_match'
    | 'magnitude_plausibility'
  label: string
  status: SkepticRuleStatus
  value: string
  threshold: string
  detail: string
  evidenceUrl: string
}

export interface SkepticEvaluation {
  rules: SkepticRuleResult[]
  passedCount: number
  flaggedCount: number
  notRunCount: number
  notApplicableCount: number
  heuristicScore: number
  heuristicFormula: string
  priority: 'HIGH' | 'MEDIUM' | 'LOW'
}

export interface ScoutEvidence {
  apiSummaryUrl: string
  apiEphemerisUrl: string | null
  detectionsApiUrl: string | null
  probabilitiesApiUrl: string | null
  explorerUrl: string
}

export interface SkyCandidate {
  id: string
  archive: ArchiveSource
  classification: string
  ra: number
  dec: number
  apparentMagnitude: number | null
  apparentMagnitudeBand: string | null
  absoluteMagnitudeH: number | null
  detections: number
  lastSeenUtc: string
  scoutMetrics: {
    arcHours: number | null
    rmsNArcsec: number | null
    neoScore: number | null
    phaScore: number | null
    uncArcmin: number | null
    uncP1Arcmin: number | null
    solarElongDeg: number | null
    lunarSepDeg: number | null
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
  lightCurve: LightCurvePoint[]
  motion: MotionTelemetry
  crossMatch: CrossMatchBundle
  skeptic: SkepticEvaluation
  evidence: ScoutEvidence
}

export interface MeasuredTokenStats {
  llmCalls: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  measuredCostUsd: number
  objectsExplained: number
  avgCostPer1kExplainedUsd: number | null
  lastProvider: string | null
  lastModel: string | null
  pricingBasis: string | null
}

export interface ScanResponse {
  ok: boolean
  scannedAt: string
  archivesQueried: string[]
  batchStats: {
    objectsScanned: number
    highPriorityHeuristic: number
    noCatalogMatchZtfCount: number
    crossMatchRanCount: number
    crossMatchUnavailableCount: number
    measuredTokensInSweep: number
    measuredCostInSweepUsd: number
  }
  candidates: SkyCandidate[]
}

export interface ExplainResponse {
  ok: boolean
  candidateId: string
  llmStatus: 'completed' | 'not_configured' | 'error'
  provider: string | null
  model: string | null
  errorMessage?: string
  skepticExplanation: string
  reporterDossier: string
  usage: {
    promptTokens: number
    completionTokens: number
    totalTokens: number
    measuredCostUsd: number
    pricingBasis: string
  }
}
