import type { VisionTriageResponse } from './_lib/types.js'

const PINNED_VISION_MODEL = process.env.GEMINI_VISION_MODEL || 'gemini-3-flash-preview'
const VISION_WINDOW_MS = 10 * 60 * 1000
const MAX_VISION_PER_IP = 40
const visionIpTimestamps = new Map<string, number[]>()
const visionCache = new Map<string, { expiresAt: number; data: VisionTriageResponse }>()

function getClientIp(req: any): string {
  const fwd = req?.headers?.['x-forwarded-for']
  return typeof fwd === 'string' && fwd.length > 0 ? fwd.split(',')[0].trim() : String(req?.socket?.remoteAddress || 'unknown')
}

function checkVisionRateLimit(ip: string): boolean {
  const now = Date.now()
  const history = (visionIpTimestamps.get(ip) ?? []).filter((t) => now - t < VISION_WINDOW_MS)
  if (history.length >= MAX_VISION_PER_IP) { visionIpTimestamps.set(ip, history); return false }
  history.push(now); visionIpTimestamps.set(ip, history); return true
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function fetchPngBase64(url: string): Promise<{ ok: boolean; status: number | null; b64: string | null }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 4500)
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { 'User-Agent': 'SkySieve-AI/0.5' } })
    if (!res.ok || !(res.headers.get('content-type') || '').includes('image')) return { ok: false, status: res.status, b64: null }
    const buf = await res.arrayBuffer()
    return buf.byteLength < 100 ? { ok: false, status: res.status, b64: null } : { ok: true, status: res.status, b64: Buffer.from(buf).toString('base64') }
  } catch {
    return { ok: false, status: null, b64: null }
  } finally { clearTimeout(timer) }
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Use POST' })
  const oid = String(req.body?.oid || '').trim()
  const candid = String(req.body?.candid || '').trim()
  const checkOnly = Boolean(req.body?.checkOnly)
  if (!oid || !candid) return res.status(400).json({ ok: false, error: 'oid and candid are required' })

  const stampUrls = {
    science: `https://avro.alerce.online/get_stamp?oid=${encodeURIComponent(oid)}&candid=${encodeURIComponent(candid)}&type=science&format=png`,
    template: `https://avro.alerce.online/get_stamp?oid=${encodeURIComponent(oid)}&candid=${encodeURIComponent(candid)}&type=template&format=png`,
    difference: `https://avro.alerce.online/get_stamp?oid=${encodeURIComponent(oid)}&candid=${encodeURIComponent(candid)}&type=difference&format=png`,
  }

  const cacheKey = `${PINNED_VISION_MODEL}:${oid}:${candid}`
  if (!checkOnly) {
    const cached = visionCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) return res.status(200).json(cached.data)
  }

  const [sci, tpl, diff] = await Promise.all([fetchPngBase64(stampUrls.science), fetchPngBase64(stampUrls.template), fetchPngBase64(stampUrls.difference)])
  const emptyUsage = (pricingBasis: string) => ({ promptTokens: 0, completionTokens: 0, thinkingTokens: 0, totalTokens: 0, estimatedPaidCostUsd: 0, pricingBasis })

  if (!sci.b64 || !diff.b64) {
    return res.status(200).json({ ok: true, oid, candid, status: 'stamp_unavailable', prediction: null, confidence: null, reason: `PNG stamps unavailable (sci=${sci.status ?? 'err'}, diff=${diff.status ?? 'err'})`, model: PINNED_VISION_MODEL, retriesUsed: 0, stampUrls, usage: emptyUsage('Stamps unavailable (0 tokens)') } satisfies VisionTriageResponse)
  }
  if (checkOnly) {
    return res.status(200).json({ ok: true, oid, candid, status: 'stamp_available', prediction: null, confidence: null, reason: 'Science & difference PNG cutouts available.', model: PINNED_VISION_MODEL, retriesUsed: 0, stampUrls, usage: emptyUsage('Availability check only (0 tokens)') } satisfies VisionTriageResponse)
  }

  if (!checkVisionRateLimit(getClientIp(req))) {
    return res.status(429).json({ ok: true, oid, candid, status: 'rate_limited', prediction: null, confidence: null, reason: `Per-IP vision rate limit (${MAX_VISION_PER_IP}/10m).`, model: PINNED_VISION_MODEL, retriesUsed: 0, stampUrls, usage: emptyUsage('Rate-limited (0 tokens)') } satisfies VisionTriageResponse)
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim()
  if (!apiKey) {
    return res.status(200).json({ ok: true, oid, candid, status: 'not_configured', prediction: null, confidence: null, reason: 'GEMINI_API_KEY not configured.', model: PINNED_VISION_MODEL, retriesUsed: 0, stampUrls, usage: emptyUsage('No key (0 tokens)') } satisfies VisionTriageResponse)
  }

  const parts: Array<Record<string, unknown>> = [
    { text: 'You are an astronomical stamp inspector. Image 1 is SCIENCE, Image 2 (if present) is TEMPLATE, last image is DIFFERENCE. Classify central source as genuine astrophysical detection ("real") or detector/subtraction artifact ("artifact"). Respond ONLY JSON: {"prediction":"real"|"artifact","confidence":"high"|"medium"|"low","reason":"max 25 words"}.' },
    { inlineData: { mimeType: 'image/png', data: sci.b64 } },
  ]
  if (tpl.b64) parts.push({ inlineData: { mimeType: 'image/png', data: tpl.b64 } })
  parts.push({ inlineData: { mimeType: 'image/png', data: diff.b64 } })

  const backoffs = [0, 2000, 4500]
  let lastErr = 'Vision call failed'; let retriesUsed = 0

  for (let attempt = 0; attempt < backoffs.length; attempt++) {
    if (attempt > 0) { retriesUsed += 1; await sleep(backoffs[attempt]) }
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(PINNED_VISION_MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { temperature: 0.1, maxOutputTokens: 1024, responseMimeType: 'application/json' } }),
      })
      if (!r.ok) {
        const body = await r.text().catch(() => '')
        lastErr = `${PINNED_VISION_MODEL} HTTP ${r.status}: ${body.slice(0, 140)}`
        if ((r.status === 503 || r.status === 429) && attempt < backoffs.length - 1) continue
        break
      }
      const data = (await r.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; totalTokenCount?: number }
      }
      const raw = data.candidates?.[0]?.content?.parts?.[0]?.text || ''
      const s = raw.indexOf('{'); const e = raw.lastIndexOf('}')
      if (s === -1 || e <= s) { lastErr = `${PINNED_VISION_MODEL} non-JSON output`; continue }
      const parsed = JSON.parse(raw.slice(s, e + 1)) as { prediction?: 'real' | 'artifact'; confidence?: 'high' | 'medium' | 'low'; reason?: string }
      if (parsed.prediction !== 'real' && parsed.prediction !== 'artifact') { lastErr = `${PINNED_VISION_MODEL} gave no valid prediction`; continue }
      const promptTokens = data.usageMetadata?.promptTokenCount ?? 0
      const completionTokens = data.usageMetadata?.candidatesTokenCount ?? 0
      const thinkingTokens = data.usageMetadata?.thoughtsTokenCount ?? 0
      const totalTokens = data.usageMetadata?.totalTokenCount ?? promptTokens + completionTokens + thinkingTokens
      const estimatedPaidCostUsd = Number(((promptTokens * 0.30 + (completionTokens + thinkingTokens) * 2.50) / 1_000_000).toFixed(6))
      const out: VisionTriageResponse = {
        ok: true, oid, candid, status: 'completed',
        prediction: parsed.prediction,
        confidence: parsed.confidence ?? 'low',
        reason: parsed.reason || 'Classified from cutouts.',
        model: PINNED_VISION_MODEL, retriesUsed, stampUrls,
        usage: { promptTokens, completionTokens, thinkingTokens, totalTokens, estimatedPaidCostUsd, pricingBasis: 'Estimated at paid Flash rates ($0.30/1M in + $2.50/1M out); $0.00 actual on free tier' },
      }
      visionCache.set(cacheKey, { expiresAt: Date.now() + 30 * 60 * 1000, data: out })
      return res.status(200).json(out)
    } catch (err) { lastErr = err instanceof Error ? err.message : 'Vision request error' }
  }

  const is429 = lastErr.includes('HTTP 429')
  return res.status(is429 ? 429 : 200).json({ ok: true, oid, candid, status: is429 ? 'rate_limited' : 'error', prediction: null, confidence: null, reason: lastErr, model: PINNED_VISION_MODEL, retriesUsed, stampUrls, usage: emptyUsage('Failed / rate-limited') } satisfies VisionTriageResponse)
}
