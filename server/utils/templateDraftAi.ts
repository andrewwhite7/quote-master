import process from 'node:process'
import { DraftError, type AnalysisBrief, type AnalyzeResult, type RawDraft } from './templateDrafts'

// One chat completion over the company's own items and quote history. The key
// stays on the server. TEMPLATE_DRAFTS_API_BASE points tests at a fake. The
// reply is item ids; prices are attached later from the catalog.

const SYSTEM = [
  'You draft quote templates for one company from its price book and, when present, its own quote history.',
  'Use only item ids from the input. Do not invent items or ids.',
  'Do not include prices. Prices are copied from the price book after you reply.',
  'Cluster items by category.',
  'When several items are the same kind of work at different levels, put each id in its own option on one template, lowest price first. Use tiers Good, Better, and Best when there are three.',
  'When an item belongs with those options as an add-on, such as a roller sold with spring choices, put its id in addOnIds.',
  'When imported jobs list item ids together, prefer that grouping.',
  'Quote history, when present, has item ids, counts, tiers, and outcomes only. Accepted means the customer approved the quote. Weight accepted quotes higher than quotes that were only sent: one accepted quote counts as three sent quotes. The weight field is that score.',
  'Prefer groupings and tiers that show up on accepted quotes, and prefer the tier customers picked.',
  'Do not mention customers, names, addresses, phone numbers, email addresses, or notes.',
  'Return JSON only: {"drafts":[{"name":"","category":"","note":"","options":[{"tier":"","name":"","itemIds":[]}],"addOnIds":[],"evidenceItemIds":[],"evidenceJobIds":[]}]}',
  'At most 8 drafts. Every id is copied from the input.',
].join(' ')

export const templateDraftsEnabled = () => !!(process.env.TEMPLATE_DRAFTS_OPENAI_KEY?.trim() || process.env.OPENAI_API_KEY?.trim())

export const templateDraftModel = () => process.env.TEMPLATE_DRAFT_MODEL?.trim() || 'gpt-4o-mini'

function apiBase() {
  return (process.env.TEMPLATE_DRAFTS_API_BASE?.trim() || 'https://api.openai.com').replace(/\/$/, '')
}

function apiKey() {
  return process.env.TEMPLATE_DRAFTS_OPENAI_KEY?.trim() || process.env.OPENAI_API_KEY?.trim() || ''
}

export async function openAiTemplateDrafts(brief: AnalysisBrief): Promise<AnalyzeResult> {
  const key = apiKey()
  if (!key) throw new DraftError(503, 'Template drafts aren’t configured.')
  const res = await fetch(`${apiBase()}/v1/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: templateDraftModel(),
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: JSON.stringify(brief) },
      ],
    }),
    signal: AbortSignal.timeout(45_000),
  }).catch(() => null)
  if (!res?.ok) {
    console.error('[template-drafts] provider failed', res?.status ?? 'network')
    throw new DraftError(502, 'Couldn’t draft templates. Try again in a moment.')
  }
  const data = await res.json().catch(() => null) as {
    choices?: { message?: { content?: unknown } }[]
    usage?: { prompt_tokens?: unknown, completion_tokens?: unknown }
  } | null
  const content = data?.choices?.[0]?.message?.content
  let parsed: { drafts?: RawDraft[] }
  try {
    parsed = typeof content === 'string' ? JSON.parse(content) as { drafts?: RawDraft[] } : {}
  } catch {
    throw new DraftError(502, 'Couldn’t draft templates. Try again in a moment.')
  }
  const usage = data?.usage
  return {
    drafts: Array.isArray(parsed.drafts) ? parsed.drafts : [],
    usage: {
      inputTokens: typeof usage?.prompt_tokens === 'number' ? usage.prompt_tokens : 0,
      outputTokens: typeof usage?.completion_tokens === 'number' ? usage.completion_tokens : 0,
    },
  }
}
