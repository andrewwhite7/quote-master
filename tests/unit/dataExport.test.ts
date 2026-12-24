import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { csvCell, csvDocument, isoDate, money } from '../../server/utils/exportCsv'
import {
  ExportError,
  companyExportFiles,
  companyForUser,
  invoicePayments,
  runExport,
  type ExportBundle,
  type ExportDb,
  type SyncRow,
} from '../../server/utils/dataExport'
import { unzipStored, zipStored } from '../../server/utils/exportZip'

function parseCsv(text: string): string[][] {
  expect(text.charCodeAt(0)).toBe(0xfeff)
  expect(text.endsWith('\r\n')).toBe(true)
  const body = text.slice(1, -2)
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!
    if (quoted) {
      if (ch === '"') {
        if (body[i + 1] === '"') { cell += '"'; i++; continue }
        quoted = false
        continue
      }
      cell += ch
      continue
    }
    if (ch === '"') { quoted = true; continue }
    if (ch === ',') { row.push(cell); cell = ''; continue }
    if (ch === '\r' && body[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; continue }
    cell += ch
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row) }
  return rows
}

function table(csv: string) {
  const parsed = parseCsv(csv)
  const headers = parsed[0] ?? []
  const rows = parsed.slice(1).map((cells) => {
    expect(cells).toHaveLength(headers.length)
    return Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? '']))
  })
  return { headers, rows }
}

function row(partial: Partial<SyncRow> & Pick<SyncRow, 'org_id' | 'id'>): SyncRow {
  return {
    data: {},
    number: null,
    status: null,
    scheduled_date: null,
    created_at: null,
    updated_at: null,
    hcp_sku: null,
    deleted: false,
    ...partial,
  }
}

const ORG = 'org-old'
const USER = 'user-1'

function member(orgId: string, userId: string, role: string, createdAt: string, active = true) {
  return { org_id: orgId, user_id: userId, role, active, created_at: createdAt }
}

function scripted(options: {
  members: unknown[]
  tables?: Record<string, unknown[]>
  memberError?: { message: string } | null
  missingSku?: boolean
  alwaysFull?: boolean
}): ExportDb & { calls: { table: string, column: string, value: unknown }[], selects: { table: string, columns: string }[] } {
  const calls: { table: string, column: string, value: unknown }[] = []
  const selects: { table: string, columns: string }[] = []
  const db = {
    calls,
    selects,
    from(table: string) {
      let columns = ''
      const api = {
        select(cols: string) {
          columns = cols
          selects.push({ table, columns: cols })
          return api
        },
        eq(column: string, value: unknown) {
          calls.push({ table, column, value })
          return api
        },
        order() { return api },
        limit() {
          return Promise.resolve({ data: options.memberError ? null : options.members, error: options.memberError ?? null })
        },
        range(from: number, to: number) {
          if (options.missingSku && table === 'catalog_items' && columns.includes('hcp_sku')) {
            return Promise.resolve({
              data: null,
              error: { code: 'PGRST204', message: "Could not find the 'hcp_sku' column of 'catalog_items' in the schema cache" },
            })
          }
          if (options.alwaysFull) {
            const batch = Array.from({ length: 1000 }, (_, index) => row({
              org_id: ORG, id: `${table}-${from}-${index}`, data: { name: 'Paged' },
            }))
            return Promise.resolve({ data: batch, error: null })
          }
          const all = options.tables?.[table] ?? []
          return Promise.resolve({ data: all.slice(from, to + 1), error: null })
        },
      }
      return api
    },
  }
  return db
}

function books(): Record<string, unknown[]> {
  const mine = 'Mina Customer'
  const secret = 'SECRET_OTHER_COMPANY'
  return {
    customers: [
      row({
        org_id: ORG, id: 'cust-a', created_at: '2026-01-02T15:04:05.000Z', updated_at: '2026-01-03T00:00:00.000Z',
        data: {
          name: 'Mina "=quoted"', phone: '+1 555 0100', email: 'mina@example.com', address: '9 Main St',
          notes: '=HYPERLINK("http://evil.test")\r\nstay', createdAt: '2026-01-02T15:04:05.000Z',
        },
      }),
      row({ org_id: 'org-new', id: 'cust-new', data: { name: secret } }),
      row({ org_id: 'org-other-user', id: 'cust-x', data: { name: 'SECRET_OTHER_USER' } }),
      row({ org_id: ORG, id: 'cust-del', deleted: true, data: { name: 'SECRET_DELETED' } }),
    ],
    catalog_items: [
      row({
        org_id: ORG, id: 'item-var', hcp_sku: 'SPR-1',
        data: {
          category: 'Springs', name: 'High Cycle', customerName: 'Springs', description: 'Pair',
          price: 10.5, cost: 4, unit: 'pair', warranty: '5-year', warrantyMonths: 60,
          variants: [{ id: 'var-1', name: 'Big', price: 12.25, cost: 5 }],
        },
      }),
      row({ org_id: ORG, id: 'item-labor', data: { name: 'Labor', price: 80, cost: 0, sku: 'LAB' } }),
      row({ org_id: 'org-new', id: 'item-secret', data: { name: secret, price: 1 } }),
    ],
    quotes: [
      row({
        org_id: ORG, id: 'q-a', number: 1002, status: 'approved', created_at: '2026-02-01T00:00:00.000Z',
        data: {
          title: 'Spring job', customerId: 'cust-a', note: 'Call first', showItems: false,
          customer: { name: mine, phone: '555', email: 'mina@example.com', address: '9 Main St' },
          options: [
            { id: 'opt-1', tier: 'Better', name: 'High-Cycle', items: [
              { id: 'line-1', name: '=Spring', description: 'Pair, installed', qty: 2, price: 10.5, cost: 3, warrantyMonths: null },
              { id: 'line-discount', name: 'Discount', qty: 1, price: -5, cost: 0 },
            ] },
            { id: 'opt-empty', tier: 'Good', name: 'Basic', items: [] },
          ],
          addOns: [{ id: 'add-1', name: 'Lube', price: 5, cost: 1 }],
          approval: {
            optionId: 'opt-1', total: 26, at: '2026-02-02T12:00:00.000Z', signedName: 'Mina',
            signature: 'data:image/png;base64,SECRET_SIGNATURE',
          },
          createdAt: '2026-02-01T00:00:00.000Z',
        },
      }),
      row({
        org_id: 'org-new', id: 'q-secret', number: 9, status: 'draft',
        data: { customer: { name: secret }, options: [{ id: 's', tier: 'Best', name: secret, items: [{ id: 'sl', name: secret, qty: 1, price: 9 }] }] },
      }),
    ],
    jobs: [
      row({
        org_id: ORG, id: 'job-a', status: 'scheduled', scheduled_date: '2026-04-05',
        data: {
          customerId: 'cust-a', customer: { name: mine, phone: '555', email: 'mina@example.com' },
          serviceAddress: '9 Main St', description: 'Tune springs', scheduledDate: '2026-04-05',
          arrivalWindow: '8-10', quoteId: 'q-a', invoiceId: 'inv-a', assigneeName: 'Alex',
          items: [{ id: 'ji', name: 'Springs', qty: 2, price: 10.5 }],
        },
      }),
      row({ org_id: 'org-new', id: 'job-secret', data: { customer: { name: secret }, description: secret } }),
    ],
    invoices: [
      row({
        org_id: ORG, id: 'inv-a', number: 44, status: 'partial',
        data: {
          total: 26, jobId: 'job-a', quoteId: 'q-a', customerId: 'cust-a',
          customer: { name: mine }, serviceAddress: '9 Main St', description: 'Springs',
          payments: [
            { id: 'pay-1', method: 'cash', amount: 10.5, at: '2026-03-04T12:00:00.000Z', by: 'owner-1' },
            { id: 'pay-1', method: 'cash', amount: 99, at: '2026-03-04T12:00:00.000Z', by: 'dup' },
            { id: 'pay-2', method: 'check', amount: 5, at: '2026-03-05T00:00:00.000Z', by: 'owner-1' },
          ],
          payment: { id: 'pay-1', method: 'cash', amount: 10.5, at: '2026-03-04T12:00:00.000Z', by: 'owner-1' },
          deposit: { amount: 10 },
        },
      }),
      row({
        org_id: 'org-new', id: 'inv-secret', number: 8,
        data: { total: 4, customer: { name: secret }, payments: [{ id: 'sp', method: 'cash', amount: 4, at: '2026-01-01T00:00:00.000Z', by: 'x' }] },
      }),
    ],
    warranties: [
      row({
        org_id: ORG, id: 'war-a',
        data: {
          source: 'manual', customerId: 'cust-a', customer: { name: mine, phone: '555', email: 'mina@example.com' },
          serviceAddress: '9 Main St', startDate: '2026-04-05', optionName: 'High-Cycle',
          components: [{ key: 'springs', category: 'springs', label: 'Springs', termMonths: 60, lifetime: false, expiresAt: '2031-04-05', coverage: 'covered' }],
          claims: [{ id: 'claim-1', at: '2026-05-01T00:00:00.000Z', note: '=broke', resolution: 'Replaced', componentKeys: ['springs'] }],
        },
      }),
      row({ org_id: 'org-new', id: 'war-secret', data: { customer: { name: secret }, optionName: secret } }),
    ],
  }
}

function filesOf(db: ReturnType<typeof scripted>) {
  return runExport(db, USER).then(zip => unzipStored(zip))
}

it('formats CSV for Excel and Sheets and blocks formula injection', () => {
  expect(money(10.5)).toBe('10.50')
  expect(money(-3.2)).toBe('-3.20')
  expect(money(0)).toBe('0.00')
  expect(money('10')).toBe('')
  expect(money(Number.NaN)).toBe('')
  expect(isoDate('2026-04-05')).toBe('2026-04-05')
  expect(isoDate('2026-02-31')).toBe('')
  expect(isoDate('2026-01-02T15:04:05.000Z')).toBe('2026-01-02T15:04:05.000Z')
  expect(isoDate('=cmd')).toBe('')
  expect(csvCell('=1+1')).toBe("'=1+1")
  expect(csvCell('+1+1')).toBe("'+1+1")
  expect(csvCell('-1+1')).toBe("'-1+1")
  expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)")
  expect(csvCell(' =1+1')).toBe("' =1+1")
  expect(csvCell('\t=1+1')).toBe("'\t=1+1")
  expect(csvCell('-12.50')).toBe('-12.50')
  expect(csvCell('10.50')).toBe('10.50')
  const doc = csvDocument(['name', 'note'], [['Ada, "A"', 'line\r\n2']])
  const parsed = table(doc)
  expect(parsed.headers).toEqual(['name', 'note'])
  expect(parsed.rows[0]).toEqual({ name: 'Ada, "A"', note: 'line\r\n2' })
})

it('keeps another company out of every file', async () => {
  const db = scripted({
    members: [
      member('org-new', USER, 'owner', '2024-01-01T00:00:00.000Z'),
      member(ORG, USER, 'admin', '2020-01-01T00:00:00.000Z'),
      member('org-other-user', 'user-2', 'owner', '2010-01-01T00:00:00.000Z'),
      member('org-inactive', USER, 'owner', '2000-01-01T00:00:00.000Z', false),
    ],
    tables: books(),
  })
  const files = await filesOf(db)
  expect(Object.keys(files).sort()).toEqual([
    'customers.csv', 'invoices.csv', 'jobs.csv', 'payments.csv', 'pricebook.csv', 'quote_lines.csv', 'quotes.csv', 'warranties.csv',
  ])
  const joined = Object.values(files).join('\n')
  expect(joined).not.toContain('SECRET_OTHER_COMPANY')
  expect(joined).not.toContain('SECRET_OTHER_USER')
  expect(joined).not.toContain('SECRET_DELETED')
  expect(joined).not.toContain('SECRET_SIGNATURE')
  expect(joined).not.toContain('org-new')
  expect(joined).not.toContain('org-other-user')

  const customers = table(files['customers.csv']!)
  expect(customers.rows).toHaveLength(1)
  expect(customers.rows[0]).toMatchObject({
    id: 'cust-a',
    name: 'Mina "=quoted"',
    phone: "'+1 555 0100",
    email: 'mina@example.com',
    address: '9 Main St',
    notes: `'=HYPERLINK("http://evil.test")\r\nstay`,
    created_at: '2026-01-02T15:04:05.000Z',
  })

  const pricebook = table(files['pricebook.csv']!)
  expect(pricebook.rows.map(item => item.name)).toEqual(['High Cycle', 'Labor'])
  expect(pricebook.rows[0]).toMatchObject({ sku: 'SPR-1', price: '12.25', cost: '5.00', variant_id: 'var-1', variant_name: 'Big', warranty_months: '60' })
  expect(pricebook.rows[1]).toMatchObject({ sku: 'LAB', price: '80.00', cost: '0.00', variant_id: '' })

  const quotes = table(files['quotes.csv']!)
  expect(quotes.rows).toHaveLength(1)
  expect(quotes.rows[0]).toMatchObject({
    id: 'q-a', number: '1002', status: 'approved', title: 'Spring job', customer_name: 'Mina Customer',
    show_line_items: 'false', approved_option_id: 'opt-1', approved_total: '26.00',
    approved_at: '2026-02-02T12:00:00.000Z', signed_name: 'Mina',
  })

  const lines = table(files['quote_lines.csv']!)
  expect(lines.rows.map(line => [line.tier, line.line_kind, line.name, line.unit_price, line.line_total])).toEqual([
    ['Better', 'item', "'=Spring", '10.50', '21.00'],
    ['Better', 'item', 'Discount', '-5.00', '-5.00'],
    ['Good', 'option', '', '', ''],
    ['', 'add_on', 'Lube', '5.00', '5.00'],
  ])
  expect(lines.rows[0]!.warranty_months).toBe('lifetime')
  expect(lines.rows[0]!.description).toBe('Pair, installed')

  const jobs = table(files['jobs.csv']!)
  expect(jobs.rows[0]).toMatchObject({
    id: 'job-a', status: 'scheduled', scheduled_date: '2026-04-05', customer_name: 'Mina Customer',
    items_total: '21.00', items: 'Springs x 2', assignee_name: 'Alex',
  })

  const invoices = table(files['invoices.csv']!)
  expect(invoices.rows[0]).toMatchObject({
    id: 'inv-a', number: '44', total: '26.00', paid_total: '15.50', balance: '10.50', deposit_amount: '10.00',
  })

  const payments = table(files['payments.csv']!)
  expect(payments.rows.map(payment => [payment.payment_id, payment.method, payment.amount, payment.paid_at])).toEqual([
    ['pay-1', 'cash', '10.50', '2026-03-04T12:00:00.000Z'],
    ['pay-2', 'check', '5.00', '2026-03-05T00:00:00.000Z'],
  ])

  const warranties = table(files['warranties.csv']!)
  expect(warranties.rows.map(entry => [entry.row_kind, entry.component_label, entry.term_months, entry.claim_note])).toEqual([
    ['component', 'Springs', '60', ''],
    ['claim', '', '', "'=broke"],
  ])
  expect(warranties.rows[0]).toMatchObject({ start_date: '2026-04-05', expires_at: '2031-04-05', coverage: 'covered' })

  const dataCalls = db.calls.filter(call => call.table !== 'members')
  expect(dataCalls.filter(call => call.column === 'org_id').map(call => call.value)).toEqual([
    ORG, ORG, ORG, ORG, ORG, ORG,
  ])
  expect(dataCalls.some(call => call.column === 'deleted' && call.value === false)).toBe(true)
  expect(dataCalls.some(call => call.value === 'org-new')).toBe(false)
  expect(db.calls.some(call => call.table === 'members' && call.column === 'user_id' && call.value === USER)).toBe(true)
})

it('refuses a tech and a caller with no company', async () => {
  const tech = scripted({ members: [member(ORG, USER, 'tech', '2020-01-01T00:00:00.000Z')], tables: books() })
  await expect(runExport(tech, USER)).rejects.toMatchObject({ statusCode: 403, message: 'Only owners and admins can export company data' })
  expect(tech.selects.map(select => select.table)).toEqual(['members'])

  const none = scripted({ members: [] })
  await expect(companyForUser(none, USER)).rejects.toMatchObject({ statusCode: 403, message: 'You are not on this team' })

  const down = scripted({ members: [], memberError: { message: 'timeout' } })
  await expect(companyForUser(down, USER)).rejects.toMatchObject({ statusCode: 503 })
})

it('pages past the first thousand rows and stops when the export is too large', async () => {
  const customers = Array.from({ length: 1001 }, (_, index) => row({
    org_id: ORG, id: `c-${String(index).padStart(4, '0')}`, data: { name: `Customer ${index}` },
  }))
  customers.push(row({ org_id: 'org-b', id: 'foreign', data: { name: 'SECRET_PAGE' } }))
  const db = scripted({
    members: [member(ORG, USER, 'owner', '2020-01-01T00:00:00.000Z')],
    tables: { customers },
  })
  const files = await filesOf(db)
  const parsed = table(files['customers.csv']!)
  expect(parsed.rows).toHaveLength(1001)
  expect(parsed.rows[0]!.name).toBe('Customer 0')
  expect(parsed.rows[1000]!.name).toBe('Customer 1000')
  expect(Object.values(files).join('\n')).not.toContain('SECRET_PAGE')

  const huge = scripted({
    members: [member(ORG, USER, 'owner', '2020-01-01T00:00:00.000Z')],
    alwaysFull: true,
  })
  await expect(runExport(huge, USER)).rejects.toBeInstanceOf(ExportError)
  await expect(runExport(huge, USER)).rejects.toMatchObject({ statusCode: 413 })
})

it('reads the price book when the sku column is not on this database yet', async () => {
  const db = scripted({
    members: [member(ORG, USER, 'owner', '2020-01-01T00:00:00.000Z')],
    missingSku: true,
    tables: {
      catalog_items: [row({ org_id: ORG, id: 'item-1', data: { name: 'Spring', sku: 'SPR-9', price: 3 } })],
    },
  })
  const files = await filesOf(db)
  expect(table(files['pricebook.csv']!).rows[0]).toMatchObject({ name: 'Spring', sku: 'SPR-9', price: '3.00' })
  const catalogSelects = db.selects.filter(select => select.table === 'catalog_items').map(select => select.columns)
  expect(catalogSelects[0]).toContain('hcp_sku')
  expect(catalogSelects[1]).not.toContain('hcp_sku')
  expect(db.calls.filter(call => call.table === 'catalog_items' && call.column === 'org_id').map(call => call.value)).toEqual([ORG, ORG])
})

it('merges the legacy invoice payment without counting it twice', () => {
  const payments = invoicePayments({
    payment: { id: 'p1', method: 'card', amount: 20, at: '2026-01-01T00:00:00.000Z' },
  })
  expect(payments).toHaveLength(1)
  expect(payments[0]!.amount).toBe(20)
})

it('still writes headers when a company has no rows', () => {
  const empty: ExportBundle = { orgId: ORG, customers: [], catalog: [], quotes: [], jobs: [], invoices: [], warranties: [] }
  const files = companyExportFiles(empty)
  expect(table(files['payments.csv']!).headers).toContain('amount')
  expect(table(files['payments.csv']!).rows).toEqual([])
  expect(table(files['quote_lines.csv']!).rows).toEqual([])
})

it('round-trips a zip of the csv files', () => {
  const packed = zipStored({ 'customers.csv': '\uFEFFid,name\r\n', 'notes.csv': 'héllo' })
  expect(unzipStored(packed)).toEqual({ 'customers.csv': '\uFEFFid,name\r\n', 'notes.csv': 'héllo' })
})

it('exports the requested company only when the caller belongs to it', async () => {
  const db = scripted({
    members: [
      member(ORG, USER, 'owner', '2020-01-01T00:00:00.000Z'),
      member('org-new', USER, 'admin', '2024-01-01T00:00:00.000Z'),
    ],
    tables: books(),
  })
  await expect(companyForUser(db, USER, 'org-new')).resolves.toEqual({ orgId: 'org-new', role: 'admin' })
  await expect(companyForUser(db, USER, 'org-other')).rejects.toMatchObject({ statusCode: 403, message: 'That company is not yours' })
  await expect(companyForUser(db, USER, 'not-a-uuid')).rejects.toMatchObject({ statusCode: 403, message: 'That company is not yours' })
  await expect(companyForUser(db, USER)).resolves.toEqual({ orgId: ORG, role: 'owner' })
})

it('does not use the service role for export', () => {
  const src = readFileSync(new URL('../../server/api/export.get.ts', import.meta.url), 'utf8')
  expect(src).not.toMatch(/adminClient|secretKey|serviceRole/)
  expect(src).toMatch(/claimedOfficeOrgId/)
})
