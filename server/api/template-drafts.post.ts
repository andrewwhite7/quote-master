// Draft quote templates from the signed-in company's price book and quotes.
// The company is the caller's membership. Nothing in the body picks a company.
// Drafts are stored apart from live templates. Prices are copied from the
// catalog. No model call when that company has no usable items.
// Quote rows sent onward keep item ids, tiers, and outcomes. The select below
// does not ask for customer, note, or title.
import { adminClient, requireOffice } from '../utils/team'
import { openAiTemplateDrafts, templateDraftsEnabled } from '../utils/templateDraftAi'
import type { QuoteHistoryRow } from '../utils/templateDraftQuotes'
import {
  DRAFT_DAILY_LIMIT,
  DRAFT_MONTH_CAP_CENTS,
  DRAFT_RESERVE_CENTS,
  DraftError,
  handleTemplateDrafts,
  rowsToCatalog,
  rowsToItems,
  rowsToJobs,
  type CatalogRow,
  type JobRow,
  type StoredDraft,
} from '../utils/templateDrafts'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  try {
    return await handleTemplateDrafts({
      authorize: async () => {
        const office = await requireOffice(event, 'Only owners and admins can draft templates.')
        return { userId: office.user.id, orgId: office.orgId }
      },
      configured: templateDraftsEnabled,
      loadItems: async (orgId) => {
        const { data, error } = await adminClient().from('catalog_items')
          .select('id, data, deleted, hcp_external_id')
          .eq('org_id', orgId)
          .eq('deleted', false)
          .not('hcp_external_id', 'is', null)
          .limit(400)
        if (error) {
          console.error('[template-drafts] price book read failed', error.code)
          throw new DraftError(503, 'Could not read the price book. Try again.')
        }
        return rowsToItems((data ?? []) as CatalogRow[])
      },
      loadQuotes: async (orgId) => {
        const { data, error } = await adminClient().from('quotes')
          .select('id, org_id, status, options:data->options, add_ons:data->addOns, picked:data->approval->>optionId, picked_addons:data->approval->addOnIds')
          .eq('org_id', orgId)
          .eq('deleted', false)
          .in('status', ['sent', 'approved'])
          .order('updated_at', { ascending: false })
          .limit(400)
        if (error) {
          console.error('[template-drafts] quote read failed', error.code)
          throw new DraftError(503, 'Could not read quotes. Try again.')
        }
        return (data ?? []) as QuoteHistoryRow[]
      },
      loadCatalogItems: async (orgId, ids) => {
        const unique = [...new Set(ids)].slice(0, 80)
        if (!unique.length) return []
        const { data, error } = await adminClient().from('catalog_items')
          .select('id, data, deleted, hcp_external_id')
          .eq('org_id', orgId)
          .eq('deleted', false)
          .in('id', unique)
        if (error) {
          console.error('[template-drafts] catalog read failed', error.code)
          throw new DraftError(503, 'Could not read the price book. Try again.')
        }
        return rowsToCatalog((data ?? []) as CatalogRow[])
      },
      loadJobs: async (orgId, items) => {
        const db = adminClient()
        const [bySource, byImported] = await Promise.all([
          db.from('jobs').select('id, data').eq('org_id', orgId).eq('deleted', false).eq('data->>source', 'housecall').limit(200),
          db.from('jobs').select('id, data').eq('org_id', orgId).eq('deleted', false).eq('data->>importedFrom', 'housecall').limit(200),
        ])
        if (bySource.error || byImported.error) {
          console.error('[template-drafts] job read failed', bySource.error?.code ?? byImported.error?.code)
          throw new DraftError(503, 'Could not read imported jobs. Try again.')
        }
        const rows = [...(bySource.data ?? []), ...(byImported.data ?? [])] as JobRow[]
        return rowsToJobs(rows, items)
      },
      takeSlot: async (orgId, userId) => {
        const { data, error } = await adminClient().rpc('take_template_draft_slot', {
          p_org: orgId,
          p_user: userId,
          p_daily_limit: DRAFT_DAILY_LIMIT,
          p_month_cap_cents: DRAFT_MONTH_CAP_CENTS,
          p_reserve_cents: DRAFT_RESERVE_CENTS,
        })
        if (error) {
          console.error('[template-drafts] limiter failed', error.code)
          return null
        }
        if (typeof data === 'number' && Number.isFinite(data)) return data
        if (typeof data === 'string' && /^[0-9]+$/.test(data)) return Number(data)
        return null
      },
      settle: async (slotId, orgId, cents) => {
        const { error } = await adminClient().rpc('settle_template_draft_cost', {
          p_id: slotId,
          p_org: orgId,
          p_cents: cents,
        })
        if (error) console.error('[template-drafts] settle failed', error.code)
      },
      analyze: openAiTemplateDrafts,
      replaceDrafts: async (orgId, userId, drafts: StoredDraft[]) => {
        const { error } = await adminClient().rpc('store_template_drafts', {
          p_org: orgId,
          p_user: userId,
          p_drafts: drafts,
        })
        if (error) {
          console.error('[template-drafts] store failed', error.code)
          throw new DraftError(502, 'Could not save the drafts. Try again.')
        }
      },
      log: line => console.info(line),
    })
  } catch (err) {
    if (err instanceof DraftError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    throw err
  }
})
