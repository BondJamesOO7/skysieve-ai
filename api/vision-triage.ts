import type { VisionTriageResponse } from './_lib/types.js'

const VISION_WINDOW_MS = 10 * 60 * 1000
const MAX_VISION_PER_IP = 30
const visionIpTimestamps = new Map<string, number[]>()
const visionCache = new Map<string, { expiresAt: number; data: VisionTriageResponse }>()

function getClientIp(req: any): string {
  const fwd = req?.headers?.['x-forwarded-for']
  if (typeof fwd === 'string' && fwd.length > 0) return fwd.split(',')[0].trim()
  return String(req?.socket?.remoteAddress || 'unknown')
}

function checkVisionRateLimit(ip: string): boolean {
  const now = Date.now()
  const history = (visionIpTimestamps.get(ip) ?? []).filter((t) => now - t < VISION_WINDOW_MS)
  if (history.length >= MAX_VISION_PER_IP) {
    visionIpTimestamps.set(ip, history)
    return false
  }
  history.push(now)
  visionIpTimestamps.set(ip, history)
  return true
}

async function fetchPngBase64(url: string): Promise<{ ok: boolean; status: number | null; b64: string | null }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 4500)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'SkySieve-AI/0.5' },
    })
    if (!res.ok) return { ok: false, status: res.status, b64: null }
    const ct = res.headers.get('content-type') || ''
    if (!ct.includes('image')) return { ok: false, status: res.status, b64: null }
    const buf = await res.arrayBuffer()
    if (buf.byteLength < 100) return { ok: false, status: res.status, b64: null }
    return { ok: true, status: res.status, b64: Buffer.from(buf).toString('base64') }
  } catch {
    return { ok: false, status: null, b64: null }
  } finally {
    clearTimeout(timer)
  }
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Use POST' })
  }

  const oid = String(req.body?.oid || '').trim()
  const candid = String(req.body?.candid || '').trim()
  if (!oid || !candid) {
    return res.status(400).json({ ok: false, error: 'oid and candid are required' })
  }

  const stampUrls = {
    science: `https://avro.alerce.online/get_stamp?oid=${encodeURIComponent(oid)}&candid=${encodeURIComponent(candid)}&type=science&format=png`,
    template: `https://avro.alerce.online/get_stamp?oid=${encodeURIComponent(oid)}&candid=${encodeURIComponent(candid)}&type=template&format=png`,
    difference: `https://avro.alerce.online/get_stamp?oid=${encodeURIComponent(oid)}&candid=${encodeURIComponent(candid)}&type=difference&format=png`,
  }

  const cacheKey = `${oid}:${candid}`
  const cached = visionCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) {
    return res.status(200).json(cached.data)
  }

  const ip = getClientIp(req)
  if (!checkVisionRateLimit(ip)) {
    const out: VisionTriageResponse = {
      ok: true,
      oid,
      candid,
      status: 'rate_limited',
      prediction: null,
      confidence: null,
      reason: `Per-IP vision rate limit reached (${MAX_VISION_PER_IP} / 10 min).`,
      model: null,
      stampUrls,
      usage: {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        estimatedPaidCostUsd: 0,
        pricingBasis: 'Rate-limited (0 tokens)',
      },
    }
    return res.status(429).json(out)
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim()
  if (!apiKey) {
    const out: VisionTriageResponse = {
      ok: true,
      oid,
      candid,
      status: 'not_configured',
      prediction: null,
      confidence: null,
      reason: 'GEMINI_API_KEY not configured.',
      model: null,
      stampUrls,
      usage: {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        estimatedPaidCostUsd: 0,
        pricingBasis: 'No API key (0 tokens)',
      },
    }
    return res.status(200).json(out)
  }

  const [sci, tpl, diff] = await Promise.all([
    fetchPngBase64(stampUrls.science),
    fetchPngBase64(stampUrls.template),
    fetchPngBase64(stampUrls.difference),
  ])

  if (!sci.b64 || !diff.b64) {
    const out: VisionTriageResponse = {
      ok: true,
      oid,
      candid,
      status: 'stamp_unavailable',
      prediction: null,
      confidence: null,
      reason: `ALeRCE PNG stamps unavailable (sci=${sci.status ?? 'err'}, diff=${diff.status ?? 'err'}).`,
      model: null,
      stampUrls,
      usage: {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        estimatedPaidCostUsd: 0,
        pricingBasis: 'Stamps unavailable (0 tokens)',
      },
    }
    return res.status(200).json(out)
  }

  const parts: Array<Record<string, unknown>> = [
    {
      text: 'You are an astronomical alert stamp inspector. Image 1 is SCIENCE, Image 2 (if present) is TEMPLATE, and the last image is DIFFERENCE. Classify whether the central source is a genuine astrophysical detection ("real", e.g. clean round PSF in difference image) or a detector/subtraction artifact ("artifact", e.g. dipole, streak, cosmic ray, bad pixel, saturation spike). Respond ONLY with JSON: {"prediction":"real"|"artifact","confidence":"high"|"medium"|"low","reason":"max 25 words"}.',
    },
    { inlineData: { mimeType: 'image/png', data: sci.b64 } },
  ]
  if (tpl.b64) parts.push({ inlineData: { mimeType: 'image/png', data: tpl.b64 } })
  parts.push({ inlineData: { mimeType: 'image/png', data: diff.b64 } })

  const models = ['gemini-3-flash-preview', 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-flash-latest']
  let lastErr = 'Vision call failed'
  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 1024,
            responseMimeType: 'application/json',
          },
        }),
      })
      if (!r.ok) {
        const body = await r.text().catch(() => '')
        lastErr = `${model} HTTP ${r.status}: ${body.slice(0, 120)}`
        if (r.status === 404 || r.status === 400 || r.status === 429) continue
        break
      }
      const data = (await r.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number }
      }
      const raw = data.candidates?.[0]?.content?.parts?.[0]?.text || ''
      const s = raw.indexOf('{')
      const e = raw.lastIndexOf('}')
      if (s === -1 || e <= s) {
        lastErr = `${model} non-JSON output`
        continue
      }
      const parsed = JSON.parse(raw.slice(s, e + 1)) as {
        prediction?: 'real' | 'artifact'
        confidence?: 'high' | 'medium' | 'low'
        reason?: string
      }
      const promptTokens = data.usageMetadata?.promptTokenCount ?? 0
      const completionTokens = data.usageMetadata?.candidatesTokenCount ?? 0
      const totalTokens = data.usageMetadata?.totalTokenCount ?? promptTokens + completionTokens
      const estimatedPaidCostUsd = Number(((promptTokens * 0.30 + completionTokens * 2.50) / 1_000_000).toFixed(6))
      const out: VisionTriageResponse = {
        ok: true,
        oid,
        candid,
        status: 'completed',
        prediction: parsed.prediction === 'artifact' ? 'artifact' : 'real',
        confidence: parsed.confidence ?? 'medium',
        reason: parsed.reason || 'Classified from science/template/difference cutouts.',
        model,
        stampUrls,
        usage: {
          promptTokens,
          completionTokens,
          totalTokens,
          estimatedPaidCostUsd,
          pricingBasis: 'Estimated at paid Flash rates ($0.30/1M in + $2.50/1M out); $0.00 actual on free tier',
        },
      }
      visionCache.set(cacheKey, { expiresAt: Date.now() + 30 * 60 * 1000, data: out })
      return res.status(200).json(out)
    } catch (err) {
      lastErr = err instanceof Error ? err.message : 'Vision request error'
    }
  }

  const is429 = lastErr.includes('429')
  const failOut: VisionTriageResponse = {
    ok: true,
    oid,
    candid,
    status: is429 ? 'rate_limited' : 'error',
    prediction: null,
    confidence: null,
    reason: lastErr,
    model: null,
    stampUrls,
    usage: {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      estimatedPaidCostUsd: 0,
      pricingBasis: 'Failed / rate-limited (0 tokens)',
    },
  }
  return res.status(is429 ? 429 : 200).json(failOut)
}
