import type { BacktestEvaluatedObject, BenchmarkSeedItem, VisionTriageResponse } from '../../api/_lib/types'

export interface PrecomputedBenchmarkSnapshot {
  version: string
  generatedAtUtc: string
  seedList: BenchmarkSeedItem[]
  evaluatedObjects: BacktestEvaluatedObject[]
  visionResults: Record<string, VisionTriageResponse>
}

export const PRECOMPUTED_SNAPSHOT: PrecomputedBenchmarkSnapshot | null = null
