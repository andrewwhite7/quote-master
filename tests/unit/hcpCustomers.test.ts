import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { isReadablePhone, normalizePhone, parseCsv, parseHcpCustomers } from '../../app/utils/hcpImport/customers'

const HEADER = 'First Name,Last Name,Mobile Number,Email,Company,Job Title,Work Number,Tags,Notes,ID,Street Line 1,Street Line 2,City,State,Postal Code,Billing?,Notes,Street Line 1_2,Street Line 2_2,City_2,State_2,Postal Code_2,Billing?_2,Notes_2'
const fixture = (name: string) => readFileSync(`tests/fixtures/hcp/${name}`, 'utf8')

describe('parseCsv', () => {
  it('handles quotes, embedded commas/newlines, escaped quotes, BOM and CRLF', () => {
    const rows = parseCsv('\uFEFFa,b\r\n"x, y","line1\nline2"\r\n"say ""hi""",z')
    expect(rows).toEqual([['a', 'b'], ['x, y', 'line1\nline2'], ['say "hi"', 'z']])
  })
})

describe('normalizePhone', () => {
  it('formats US numbers as E.164 and keeps unreadable values trimmed', () => {
    expect(normalizePhone('555.010.0101')).toBe('+15550100101')
    expect(normalizePhone('+1 555-010-0102')).toBe('+15550100102')
    expect(normalizePhone(' 12345 ')).toBe('12345')
    expect(normalizePhone('')).toBe('')
  })

  it('treats text with fewer than 7 digits as unreadable', () => {
    expect(isReadablePhone('not-a-phone')).toBe(false)
    expect(isReadablePhone('12345')).toBe(false)
    expect(isReadablePhone('555-0100')).toBe(true)
    expect(isReadablePhone('2025550101')).toBe(true)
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
    const { customers } = parseHcpCustomers('\uFEFF' + csv)
    const c = customers[0]!
    expect(c).toMatchObject({
      name: 'Test Person', phone: '+15550100101', email: 'test@example.com',
      externalId: 'C1', company: 'Fake Co', jobTitle: 'Owner', workPhone: '+15550100199',
      tags: ['vip', 'repeat'],
    })
    expect(c.notes).toContain('Gate code,\nis fake')
    expect(c.notes).toContain('Work: +15550100199')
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
    expect(warnings.filter((w) => w.code === 'empty-row')).toEqual([])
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

  it('reads a realistic Housecall Pro export, including home-only phones and Address_1 columns', () => {
    const { customers, warnings, unknownColumns } = parseHcpCustomers('\uFEFF' + fixture('customers-export.csv'))
    expect(unknownColumns).toEqual(expect.arrayContaining(['Customer Type', 'Lead Source']))
    const aspen = customers.find(c => c.externalId === 'FAKE-C1')!
    expect(aspen).toMatchObject({
      name: 'Aspen Fake', phone: '+12025550101', homePhone: '+12025550102', workPhone: '+12025550103',
      email: 'aspen.fake@example.invalid', address: '10 Fake St, Apt 2, Faketown, OR 97000',
    })
    expect(aspen.notes).toContain('Gate code is 0000')
    expect(aspen.notes).toContain('Home: +12025550102')
    expect(aspen.emails).toContain('aspen.office@example.invalid')
    const birch = customers.find(c => c.externalId === 'FAKE-C2')!
    expect(birch.phone).toBe('+12025550110')
    const cedar = customers.find(c => c.externalId === 'FAKE-C3')!
    expect(cedar.phone).toBe('+12025550120')
    expect(warnings.some(w => w.code === 'duplicate-phone')).toBe(true)
  })

  it('keeps both customers when they share a work phone', () => {
    const { customers, warnings } = parseHcpCustomers(`First Name,Last Name,Mobile Number,Work Number,Email
Pat,One,2025550201,2025550299,pat.one@example.invalid
Pat,Two,2025550202,2025550299,pat.two@example.invalid
`)
    expect(customers.map(c => c.name)).toEqual(['Pat One', 'Pat Two'])
    expect(customers[0]!.phone).toBe('+12025550201')
    expect(customers[1]!.phone).toBe('+12025550202')
    expect(customers[0]!.workPhone).toBe('+12025550299')
    expect(customers[1]!.workPhone).toBe('+12025550299')
    expect(warnings.some(w => w.code === 'duplicate-phone')).toBe(true)
    expect(warnings.find(w => w.code === 'duplicate-phone')!.message).not.toMatch(/skipped/)
  })

  it('keeps a raw phone when E.164 parsing fails and still reads renamed headers', () => {
    const { customers, unknownColumns } = parseHcpCustomers(fixture('customers-messy.csv'))
    expect(unknownColumns).toEqual(['Favorite Color'])
    expect(customers[0]).toMatchObject({
      name: 'Pat Messy', phone: '+15035550199', email: 'pat.messy@example.invalid',
      workPhone: '+15035550199',
    })
    expect(customers[0]!.notes).toContain('Quoted, comma and "quotes"')
  })

  it('warns on an unreadable phone and does not store it as a phone or in notes', () => {
    const { customers, warnings } = parseHcpCustomers(fixture('customers-messy.csv'))
    expect(warnings.find(w => w.code === 'invalid-phone')).toMatchObject({
      row: 2,
      previewMessage: `Row 2 has an unreadable Home phone "not-a-phone". It won't be saved as a phone.`,
      message: 'Row 2 has an unreadable Home phone "not-a-phone". It was not saved as a phone.',
    })
    expect(customers[0]!.homePhone).toBe('')
    expect(customers[0]!.phones.some(p => p.raw === 'not-a-phone' || p.value === 'not-a-phone')).toBe(false)
    expect(customers[0]!.notes).not.toContain('not-a-phone')
    expect(customers[0]!.phone).toBe('+15035550199')
  })
})
