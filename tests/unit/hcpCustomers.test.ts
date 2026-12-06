import { describe, expect, it } from 'vitest'
import { normalizePhone, parseCsv, parseHcpCustomers } from '../../app/utils/hcpImport/customers'

const HEADER = 'First Name,Last Name,Mobile Number,Email,Company,Job Title,Work Number,Tags,Notes,ID,Street Line 1,Street Line 2,City,State,Postal Code,Billing?,Notes,Street Line 1_2,Street Line 2_2,City_2,State_2,Postal Code_2,Billing?_2,Notes_2'

describe('parseCsv', () => {
  it('handles quotes, embedded commas/newlines, escaped quotes, BOM and CRLF', () => {
    const rows = parseCsv('﻿a,b\r\n"x, y","line1\nline2"\r\n"say ""hi""",z')
    expect(rows).toEqual([['a', 'b'], ['x, y', 'line1\nline2'], ['say "hi"', 'z']])
  })
})

describe('normalizePhone', () => {
  it('formats 10 and 11 digit US numbers, leaves others trimmed', () => {
    expect(normalizePhone('555.010.0101')).toBe('(555) 010-0101')
    expect(normalizePhone('+1 555-010-0102')).toBe('(555) 010-0102')
    expect(normalizePhone(' 12345 ')).toBe('12345')
    expect(normalizePhone('')).toBe('')
  })
})

describe('parseHcpCustomers', () => {
  const csv = [
    HEADER,
    'Test,Person,555-010-0101, test@example.com ,Fake Co,Owner,5550100199,"vip, repeat","Gate code,\nis fake",C1,1 Fake St,Apt 2,Faketown,OR,97000,No,Front door,9 Billing Rd,,Elsewhere,OR,97001,Yes,',
    ',,,,,,,,,,,,,,,,,,,,,,,',
    'NoContact,,,,,,,,,,,,,,,,,,,,,,,',
    'Dup,Id,555-010-0103,,,,,,,C1,,,,,,,,,,,,,,',
    'Same,Name,(555) 010-0104,,,,,,,C4,,,,,,,,,,,,,,',
    'same,name,5550100104,,,,,,,C5,,,,,,,,,,,,,,',
  ].join('\r\n')

  it('parses fields, normalizes phone, trims email, keeps HCP id', () => {
    const { customers } = parseHcpCustomers('﻿' + csv)
    const c = customers[0]!
    expect(c).toMatchObject({
      name: 'Test Person', phone: '(555) 010-0101', email: 'test@example.com',
      externalId: 'C1', company: 'Fake Co', jobTitle: 'Owner', workPhone: '(555) 010-0199',
      tags: ['vip', 'repeat'], notes: 'Gate code,\nis fake',
    })
  })

  it('maps multiple addresses and keeps the billing flag', () => {
    const c = parseHcpCustomers(csv).customers[0]!
    expect(c.addresses).toHaveLength(2)
    expect(c.addresses[0]).toMatchObject({ line1: '1 Fake St', billing: false, notes: 'Front door', text: '1 Fake St, Apt 2, Faketown, OR 97000' })
    expect(c.addresses[1]).toMatchObject({ line1: '9 Billing Rd', billing: true, text: '9 Billing Rd, Elsewhere, OR 97001' })
    expect(c.address).toBe('1 Fake St, Apt 2, Faketown, OR 97000')
  })

  it('warns instead of crashing on rows with no name, phone or email', () => {
    const { customers, warnings } = parseHcpCustomers(csv)
    expect(customers.map((c) => c.name)).toEqual(['Test Person', 'NoContact', 'Dup Id', 'Same Name', 'same name'])
    expect(warnings.filter((w) => w.code === 'empty-row')).toEqual([]) // blank lines are skipped silently
    const w = parseHcpCustomers(HEADER + '\n,,,,Fake Co,Boss,,,,X1').warnings
    expect(w).toHaveLength(1)
    expect(w[0]).toMatchObject({ code: 'empty-row', row: 2 })
  })

  it('reports duplicate HCP IDs and identical name+phone', () => {
    const { warnings } = parseHcpCustomers(csv)
    expect(warnings.find((w) => w.code === 'duplicate-id')).toMatchObject({ row: 5 })
    expect(warnings.find((w) => w.code === 'duplicate-name-phone')).toMatchObject({ row: 7 })
  })

  it('tolerates odd header case/whitespace and missing columns', () => {
    const { customers } = parseHcpCustomers('  first name ,LAST NAME,email\nA,B,a@example.com')
    expect(customers).toHaveLength(1)
    expect(customers[0]).toMatchObject({ name: 'A B', email: 'a@example.com', phone: '', addresses: [], address: '' })
  })

  it('handles empty input', () => {
    expect(parseHcpCustomers('')).toEqual({ customers: [], warnings: [] })
  })
})
