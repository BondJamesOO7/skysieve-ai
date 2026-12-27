import { createHash } from 'node:crypto'
import type { ExplainResponse, SkyCandidate } from './_lib/types.js'

const MAX_PAYLOAD_CHARS = 60_000

/** The candidate comes from the browser, so its shape and size are checked before anything uses it. */
function isValidCandidate(c: any): boolean {
  const okQuery = (q: any) => q && typeof q.status === 'string' && Array.isArray(q.matches)
  return (
    typeof c?.id === 'string' && /^[A-Za-z0-9_.\- ]{1,40}$/.test(c.id) &&
    okQuery(c.crossMatch?.simbad) && okQuery(c.crossMatch?.gaia) && okQuery(c.crossMatch?.skybot) &&
    Array.isArray(c.skeptic?.rules)
  )
}

interface VisibilityContext {
  observerLabel: string
  latitude: number
  longitude: number
  targetAltNowDeg: number | null
  sunAltNowDeg: number | null
  moonAltNowDeg: number | null
  moonIlluminationPct: number | null
  moonSeparationDeg: number | null
  darkObservableHoursNext24h: number | null
  projectedPlus12hRa: number | null
  projectedPlus12hDec: number | null
}

// Per-IP sliding window rate limiter + per-object response cache
const IP_WINDOW_MS = 10 * 60 * 1000
const MAX_REQUESTS_PER_IP = 12
const OBJECT_CACHE_TTL_MS = 15 * 60 * 1000
const ipRequestTimestamps = new Map<string, number[]>()
const explainObjectCache = new Map<string, { expiresAt: number; response: ExplainResponse }>()

function getClientIp(req: any): string {
  const fwd = req?.headers?.['x-forwarded-for']
  if (typeof fwd === 'string' && fwd.length > 0) return fwd.split(',')[0].trim()
  return String(req?.socket?.remoteAddress || 'unknown')
}

function checkIpRateLimit(ip: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now()
  const history = (ipRequestTimestamps.get(ip) ?? []).filter((t) => now - t < IP_WINDOW_MS)
  if (history.length >= MAX_REQUESTS_PER_IP) {
    const oldest = history[0]
    const retryAfterSec = Math.max(1, Math.ceil((IP_WINDOW_MS - (now - oldest)) / 1000))
    ipRequestTimestamps.set(ip, history)
    return { allowed: false, retryAfterSec }
  }
  history.push(now)
  ipRequestTimestamps.set(ip, history)
  return { allowed: true, retryAfterSec: 0 }
}

function buildDeterministicFallback(
  candidate: SkyCandidate,
  vis: VisibilityContext | undefined,
  reasonLabel: string,
): {
  skepticExplanation: string
  reporterDossier: string
} {
  const firedSummary = candidate.skeptic.rules
    .map((r) => `${r.label}: ${r.status} (${r.value})`)
    .join('; ')

  const magText =
    candidate.archive === 'NASA JPL Scout'
      ? `H=${candidate.absoluteMagnitudeH ?? 'n/a'} mag (absolute), V=${candidate.apparentMagnitude ?? 'n/a'} mag (apparent)`
      : `${candidate.apparentMagnitudeBand ?? 'mag'}=${candidate.apparentMagnitude ?? 'n/a'} mag`

  const visText = vis
    ? `Observer ${vis.observerLabel} (${vis.latitude.toFixed(2)}°, ${vis.longitude.toFixed(2)}°): target alt ${vis.targetAltNowDeg?.toFixed(1) ?? 'n/a'}°, Sun alt ${vis.sunAltNowDeg?.toFixed(1) ?? 'n/a'}°, Moon sep ${vis.moonSeparationDeg?.toFixed(1) ?? 'n/a'}°, dark observable hours next 24h: ${vis.darkObservableHoursNext24h?.toFixed(1) ?? 'n/a'}h.`
    : 'Local visibility computed client-side.'

  return {
    skepticExplanation: `Deterministic rule summary (${reasonLabel}): ${firedSummary}. Heuristic score ${candidate.skeptic.heuristicScore}/100.`,
    reporterDossier: `${candidate.id} [${candidate.archive} · ${candidate.classification}] at RA ${candidate.ra}°, Dec ${candidate.dec}° (${magText}, ${candidate.detections} obs). SIMBAD: ${candidate.crossMatch.simbad.status} (${candidate.crossMatch.simbad.rawSummary}). Gaia DR3: ${candidate.crossMatch.gaia.status} (${candidate.crossMatch.gaia.rawSummary}). ${visText} Note: unconfirmed catalog candidate; cannot confirm discovery or submit to MPC.`,
  }
}

function buildPromptPayload(candidate: SkyCandidate, vis?: VisibilityContext) {
  return {
    candidateId: candidate.id,
    archive: candidate.archive,
    classification: candidate.classification,
    coordinatesJ2000: { raDeg: candidate.ra, decDeg: candidate.dec },
    photometry: {
      apparentMagnitude: candidate.apparentMagnitude,
      apparentBand: candidate.apparentMagnitudeBand,
      absoluteMagnitudeH: candidate.absoluteMagnitudeH,
    },
    detections: candidate.detections,
    lastSeenUtc: candidate.lastSeenUtc,
    scoutMetrics: candidate.scoutMetrics,
    ztfMetrics: candidate.ztfMetrics,
    motion: candidate.motion,
    crossMatch: {
      simbad: {
        status: candidate.crossMatch.simbad.status,
        reason: candidate.crossMatch.simbad.reason ?? null,
        matches: candidate.crossMatch.simbad.matches,
      },
      gaiaDr3: {
        status: candidate.crossMatch.gaia.status,
        reason: candidate.crossMatch.gaia.reason ?? null,
        matches: candidate.crossMatch.gaia.matches,
      },
      skybot: {
        status: candidate.crossMatch.skybot.status,
        reason: candidate.crossMatch.skybot.reason ?? null,
        matches: candidate.crossMatch.skybot.matches,
      },
    },
    skepticRulesFired: candidate.skeptic.rules.map((r) => ({
      rule: r.label,
      status: r.status,
      value: r.value,
      threshold: r.threshold,
    })),
    heuristicScore: candidate.skeptic.heuristicScore,
    visibility: vis ?? null,
  }
}

const SYSTEM_PROMPT = `You are two strict astronomical triage assistants (Skeptic Explainer and Reporter) working ONLY from the structured JSON evidence provided by deterministic code.
RULES:
1. NEVER invent, guess, or extrapolate any check result, sigma value, satellite check, Pan-STARRS result, MPC clearance, or magnitude not explicitly present in the input JSON.
2. If any query has status "not_run" or a field is null, explicitly state that it was not run or unavailable.
3. Keep Scout absolute magnitude H and apparent V magnitude separate.
4. State clearly in the dossier if a candidate is unconfirmed and requires independent follow-up.
5. Respond ONLY with valid JSON: {"skepticExplanation": string, "reporterDossier": string}, max 90 words each.`

let cachedDiscoveredGeminiModels: string[] | null = null
let cachedWorkingGeminiModel: string | null = null

async function discoverGeminiModels(apiKey: string): Promise<string[]> {
  if (cachedDiscoveredGeminiModels && cachedDiscoveredGeminiModels.length > 0) {
    return cachedDiscoveredGeminiModels
  }
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`)
    if (!res.ok) return []
    const json = (await res.json()) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>
    }
    const usable = (json.models ?? [])
      .filter((m) => m.name && Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => m.name!.replace(/^models\//, ''))
    const sorted = usable.sort((a, b) => (a.includes('flash') ? 0 : 1) - (b.includes('flash') ? 0 : 1))
    cachedDiscoveredGeminiModels = sorted
    return sorted
  } catch {
    return []
  }
}

async function tryGeminiModel(apiKey: string, model: string, payloadJson: string, disableThinking: boolean) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`
  const generationConfig: Record<string, unknown> = {
    temperature: 0.1,
    maxOutputTokens: disableThinking ? 2048 : 4096,
    responseMimeType: 'application/json',
  }
  if (disableThinking) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 }
  }

  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: 'user', parts: [{ text: payloadJson }] }],
      generationConfig,
    }),
  })
}

async function callGemini(apiKey: string, payloadJson: string) {
  const baseCandidates = process.env.GEMINI_MODEL
    ? [process.env.GEMINI_MODEL]
    : ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-3-flash-preview', 'gemini-flash-latest']

  const initialCandidates = cachedWorkingGeminiModel
    ? [cachedWorkingGeminiModel, ...baseCandidates.filter((m) => m !== cachedWorkingGeminiModel)]
    : baseCandidates

  let lastError = 'No Gemini model succeeded'

  const tryList = async (models: string[]) => {
    for (const model of models) {
      let res = await tryGeminiModel(apiKey, model, payloadJson, true)
      if (res.status === 400) {
        res = await tryGeminiModel(apiKey, model, payloadJson, false)
      }
      if (!res.ok) {
        const errBody = await res.text()
        lastError = `Gemini (${model}) HTTP ${res.status}: ${errBody.slice(0, 140)}`
        if (res.status === 404 || res.status === 400 || res.status === 429) continue
        throw new Error(lastError)
      }

      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number }
      }
      const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || ''
      let parsed: { skepticExplanation?: string; reporterDossier?: string } = {}
      const startIdx = rawText.indexOf('{')
      const endIdx = rawText.lastIndexOf('}')
      if (startIdx !== -1 && endIdx > startIdx) {
        try {
          parsed = JSON.parse(rawText.slice(startIdx, endIdx + 1)) as {
            skepticExplanation?: string
            reporterDossier?: string
          }
        } catch {
          lastError = `Gemini (${model}) returned invalid JSON`
          continue
        }
      } else {
        lastError = `Gemini (${model}) returned empty/non-JSON output`
        continue
      }

      cachedWorkingGeminiModel = model
      const promptTokens = data.usageMetadata?.promptTokenCount ?? 0
      const completionTokens = data.usageMetadata?.candidatesTokenCount ?? 0
      const totalTokens = data.usageMetadata?.totalTokenCount ?? promptTokens + completionTokens
      const measuredCostUsd = (promptTokens * 0.30 + completionTokens * 2.50) / 1_000_000
      return {
        provider: 'Google Gemini',
        model,
        parsed,
        promptTokens,
        completionTokens,
        totalTokens,
        measuredCostUsd,
        pricingBasis: 'Estimated at paid Flash rates ($0.30/1M in + $2.50/1M out); $0.00 actual on free tier',
      }
    }
    return null
  }

  const firstAttempt = await tryList(initialCandidates)
  if (firstAttempt) return firstAttempt

  const discovered = await discoverGeminiModels(apiKey)
  const remaining = discovered.filter((m) => !initialCandidates.includes(m)).slice(0, 6)
  if (remaining.length > 0) {
    const secondAttempt = await tryList(remaining)
    if (secondAttempt) return secondAttempt
  }

  throw new Error(`${lastError}${discovered.length > 0 ? ` | Available: ${discovered.slice(0, 5).join(', ')}` : ''}`)
}

async function callOpenAI(apiKey: string, payloadJson: string) {
  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini'
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: payloadJson },
      ],
    }),
  })
  if (!res.ok) {
    const errBody = await res.text()
    throw new Error(`OpenAI HTTP ${res.status}: ${errBody.slice(0, 160)}`)
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
  }
  const text = data.choices?.[0]?.message?.content || '{}'
  const parsed = JSON.parse(text) as { skepticExplanation?: string; reporterDossier?: string }
  const promptTokens = data.usage?.prompt_tokens ?? 0
  const completionTokens = data.usage?.completion_tokens ?? 0
  const totalTokens = data.usage?.total_tokens ?? promptTokens + completionTokens
  const measuredCostUsd = (promptTokens * 0.15 + completionTokens * 0.60) / 1_000_000
  return {
    provider: 'OpenAI',
    model,
    parsed,
    promptTokens,
    completionTokens,
    totalTokens,
    measuredCostUsd,
    pricingBasis: 'Estimated at paid rates ($0.15/1M in + $0.60/1M out)',
  }
}

async function callAnthropic(apiKey: string, payloadJson: string) {
  const model = process.env.ANTHROPIC_MODEL || 'claude-3-5-haiku-latest'
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: 400,
      temperature: 0.1,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: payloadJson }],
    }),
  })
  if (!res.ok) {
    const errBody = await res.text()
    throw new Error(`Anthropic HTTP ${res.status}: ${errBody.slice(0, 160)}`)
  }
  const data = (await res.json()) as {
    content?: Array<{ text?: string }>
    usage?: { input_tokens?: number; output_tokens?: number }
  }
  const raw = data.content?.[0]?.text || '{}'
  const jsonSlice = raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1) || '{}'
  const parsed = JSON.parse(jsonSlice) as { skepticExplanation?: string; reporterDossier?: string }
  const promptTokens = data.usage?.input_tokens ?? 0
  const completionTokens = data.usage?.output_tokens ?? 0
  const totalTokens = promptTokens + completionTokens
  const measuredCostUsd = (promptTokens * 0.80 + completionTokens * 4.00) / 1_000_000
  return {
    provider: 'Anthropic',
    model,
    parsed,
    promptTokens,
    completionTokens,
    totalTokens,
    measuredCostUsd,
    pricingBasis: 'Estimated at paid rates ($0.80/1M in + $4.00/1M out)',
  }
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Use POST' })
  }

  const candidate = req.body?.candidate as SkyCandidate
  const visibility = req.body?.visibility as VisibilityContext | undefined
  if (!isValidCandidate(candidate) || JSON.stringify(req.body).length > MAX_PAYLOAD_CHARS) {
    return res.status(400).json({ ok: false, error: 'Missing or invalid candidate payload' })
  }

  // Return cached per-object explanation before counting against rate limit
  // Keyed by everything sent to the model: altered data can never be served to someone else.
  const cacheKey = createHash('sha256').update(JSON.stringify(buildPromptPayload(candidate!, visibility))).digest('hex')
  const cached = explainObjectCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) {
    return res.status(200).json({ ...cached.response, cached: true })
  }

  const ip = getClientIp(req)
  const rl = checkIpRateLimit(ip)
  if (!rl.allowed) {
    res.setHeader('Retry-After', String(rl.retryAfterSec))
    const fallback = buildDeterministicFallback(candidate, visibility, `rate-limited per IP; retry in ${rl.retryAfterSec}s`)
    const out: ExplainResponse = {
      ok: true,
      candidateId: candidate.id,
      llmStatus: 'rate_limited',
      provider: null,
      model: null,
      errorMessage: `Rate limit reached (${MAX_REQUESTS_PER_IP} explain calls / 10 min per IP). Retry in ${rl.retryAfterSec}s.`,
      skepticExplanation: fallback.skepticExplanation,
      reporterDossier: fallback.reporterDossier,
      usage: {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        measuredCostUsd: 0,
        pricingBasis: `Per-IP rate limit reached (retry in ${rl.retryAfterSec}s)`,
      },
    }
    return res.status(429).json(out)
  }

  const geminiKey = process.env.GEMINI_API_KEY?.trim()
  const openaiKey = process.env.OPENAI_API_KEY?.trim()
  const anthropicKey = process.env.ANTHROPIC_API_KEY?.trim()

  if (!geminiKey && !openaiKey && !anthropicKey) {
    const fallback = buildDeterministicFallback(candidate, visibility, 'no LLM API key configured in Vercel env')
    const out: ExplainResponse = {
      ok: true,
      candidateId: candidate.id,
      llmStatus: 'not_configured',
      provider: null,
      model: null,
      skepticExplanation: fallback.skepticExplanation,
      reporterDossier: fallback.reporterDossier,
      usage: {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        measuredCostUsd: 0,
        pricingBasis: 'No LLM API key configured (0 tokens used)',
      },
    }
    return res.status(200).json(out)
  }

  const payloadJson = JSON.stringify(buildPromptPayload(candidate, visibility))
  try {
    const result = geminiKey
      ? await callGemini(geminiKey, payloadJson)
      : openaiKey
        ? await callOpenAI(openaiKey, payloadJson)
        : await callAnthropic(anthropicKey!, payloadJson)

    const fallback = buildDeterministicFallback(candidate, visibility, 'LLM partial response')
    const out: ExplainResponse = {
      ok: true,
      candidateId: candidate.id,
      llmStatus: 'completed',
      provider: result.provider,
      model: result.model,
      skepticExplanation: result.parsed.skepticExplanation || fallback.skepticExplanation,
      reporterDossier: result.parsed.reporterDossier || fallback.reporterDossier,
      usage: {
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
        totalTokens: result.totalTokens,
        measuredCostUsd: Number(result.measuredCostUsd.toFixed(6)),
        pricingBasis: result.pricingBasis,
      },
    }
    explainObjectCache.set(cacheKey, { expiresAt: Date.now() + OBJECT_CACHE_TTL_MS, response: out })
    return res.status(200).json(out)
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'LLM request failed'
    const is429 = msg.includes('HTTP 429')
    const fallback = buildDeterministicFallback(candidate, visibility, `LLM error: ${msg}`)
    const out: ExplainResponse = {
      ok: true,
      candidateId: candidate.id,
      llmStatus: is429 ? 'rate_limited' : 'error',
      provider: geminiKey ? 'Google Gemini' : openaiKey ? 'OpenAI' : 'Anthropic',
      model: null,
      errorMessage: is429 ? 'Upstream Gemini free-tier quota/rate limit (HTTP 429). Please wait ~60s.' : msg,
      skepticExplanation: fallback.skepticExplanation,
      reporterDossier: fallback.reporterDossier,
      usage: {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        measuredCostUsd: 0,
        pricingBasis: is429 ? 'Gemini upstream HTTP 429 quota/rate limit' : `LLM call failed: ${msg}`,
      },
    }
    return res.status(is429 ? 429 : 200).json(out)
  }
}
