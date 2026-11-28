import { describe, expect, it } from 'vitest'

import { CLIENT_FIELD_NAMES, CLIENT_FIELDS, LEGAL_NAME_MAX } from '../../src/modules/client/fields.mts'
import { readClientCreate, readClientFields, readClientUpdate, readLegalName } from '../../src/modules/client/input.mts'
import { toClient, toClientNote } from '../../src/modules/client/model.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown

/** The contract with the SPA: every optional text field of a client, and the cap of each (null: no cap but its own shape). */
const CAPS: Record<string, number | null> = {
  tradingName: 200,
  vatNumber: 32,
  taxCode: 32,
  addressLine: 200,
  postalCode: 20,
  city: 100,
  province: 100,
  countryCode: null,
  email: null,
  phone: 40,
  pec: null,
  sdiCode: 16,
  billingEmail: null,
  billingAddressLine: 200,
  billingPostalCode: 20,
  billingCity: 100,
  billingProvince: 100,
  billingCountryCode: null,
  iban: null,
  contactName: 200,
  contactPhone: 40,
  contactEmail: null
}

const PLAIN = Object.entries(CAPS).filter(([, cap]) => cap !== null) as [string, number][]
const EMAILS = ['email', 'pec', 'billingEmail', 'contactEmail']
const COUNTRIES = ['countryCode', 'billingCountryCode']

describe('CLIENT_FIELDS', () => {
  it('lists exactly the optional text columns of client, in the order the schema shows them', () => {
    expect(CLIENT_FIELD_NAMES).toEqual(Object.keys(CAPS))
    expect(Object.keys(CLIENT_FIELDS)).toEqual(Object.keys(CAPS))
    expect(LEGAL_NAME_MAX).toBe(200)
  })

  it.each(PLAIN)('%s is free text: trimmed, blank is null, and %d characters at most', (field, cap) => {
    const read = CLIENT_FIELDS[field as keyof typeof CLIENT_FIELDS]

    expect(read('  some value ')).toBe('some value')
    expect(read('')).toBeNull()
    expect(read('  \n ')).toBeNull()
    expect(read('x'.repeat(cap))).toHaveLength(cap)
    expect(() => read('x'.repeat(cap + 1))).toThrow(BAD_USER_INPUT)
    expect(() => read('a\u0000b')).toThrow(BAD_USER_INPUT)
  })

  it.each(EMAILS)('%s is an email address in its normal form', (field) => {
    const read = CLIENT_FIELDS[field as keyof typeof CLIENT_FIELDS]

    expect(read('  Info@Example.TEST ')).toBe('info@example.test')
    expect(read('')).toBeNull()
    expect(read('   ')).toBeNull()

    for (const bad of ['info', 'info@', '@example.test', 'info@example', 'a b@example.test', 'a@@example.test']) {
      expect(() => read(bad)).toThrow(BAD_USER_INPUT)
    }

    expect(read(`${'a'.repeat(64)}@${'b'.repeat(186)}.it`)).toHaveLength(254)
    expect(() => read(`${'a'.repeat(64)}@${'b'.repeat(187)}.it`)).toThrow(BAD_USER_INPUT)
  })

  it.each(COUNTRIES)('%s is two letters, upper-cased', (field) => {
    const read = CLIENT_FIELDS[field as keyof typeof CLIENT_FIELDS]

    expect(read('IT')).toBe('IT')
    expect(read(' it ')).toBe('IT')
    expect(read('Gb')).toBe('GB')
    expect(read('')).toBeNull()
    expect(read('  ')).toBeNull()

    for (const bad of ['I', 'ITA', '1IT', 'IT1', 'I1', '12', 'I-', 'İT', 'I T', 'IT\n1', 'x'.repeat(17)]) {
      expect(() => read(bad)).toThrow(BAD_USER_INPUT)
    }
  })

  it('iban is stored without spaces, upper case, once its check passes', () => {
    expect(CLIENT_FIELDS.iban(' it60 x054 2811 1010 0000 0123 456 ')).toBe('IT60X0542811101000000123456')
    expect(CLIENT_FIELDS.iban('')).toBeNull()
    expect(CLIENT_FIELDS.iban('   ')).toBeNull()
    expect(() => CLIENT_FIELDS.iban('IT60 X054 2811 1010 0000 0123 457')).toThrow(BAD_USER_INPUT)
    expect(() => CLIENT_FIELDS.iban('not an iban')).toThrow(BAD_USER_INPUT)
    expect(() => CLIENT_FIELDS.iban(`IT60 X054 2811 1010 0000 0123 456${' '.repeat(40)}0`)).toThrow(BAD_USER_INPUT)
  })
})

describe('readLegalName', () => {
  it('trims and takes 1 to 200 characters', () => {
    expect(readLegalName('  Acme Srl ')).toBe('Acme Srl')
    expect(readLegalName('x'.repeat(200))).toHaveLength(200)
    expect(() => readLegalName('x'.repeat(201))).toThrow(BAD_USER_INPUT)
  })

  it.each([[''], ['  '], [null]])('refuses %j: a client has a legal name', (raw) => {
    expect(() => readLegalName(raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readClientFields', () => {
  it('names nothing when the input names nothing', () => {
    expect(readClientFields({})).toEqual({})
  })

  it('names only what the input names, each through its own reader', () => {
    expect(
      readClientFields({ city: ' Roma ', email: 'A@B.IT', countryCode: 'it', iban: 'it60 x054 2811 1010 0000 0123 456' })
    ).toEqual({
      city: 'Roma',
      email: 'a@b.it',
      countryCode: 'IT',
      iban: 'IT60X0542811101000000123456'
    })
  })

  it('answers null for null and blank, every field', () => {
    const nulls = Object.fromEntries(CLIENT_FIELD_NAMES.map((name) => [name, null]))
    const blanks = Object.fromEntries(CLIENT_FIELD_NAMES.map((name) => [name, '  ']))

    expect(readClientFields(nulls)).toEqual(nulls)
    expect(readClientFields(blanks)).toEqual(nulls)
  })

  it('reads every field there is', () => {
    const everything = Object.fromEntries(
      CLIENT_FIELD_NAMES.map((name) => [
        name,
        EMAILS.includes(name)
          ? 'x@example.test'
          : COUNTRIES.includes(name)
            ? 'IT'
            : name === 'iban'
              ? 'IT60X0542811101000000123456'
              : 'v'
      ])
    )

    expect(Object.keys(readClientFields(everything))).toEqual(CLIENT_FIELD_NAMES)
  })

  it.each(CLIENT_FIELD_NAMES)('refuses a bad %s, and says nothing of the others', (field) => {
    const bad = EMAILS.includes(field) || COUNTRIES.includes(field) || field === 'iban' ? '!!' : 'x'.repeat(300)

    expect(() => readClientFields({ [field]: bad })).toThrow(BAD_USER_INPUT)
  })
})

describe('readClientCreate and readClientUpdate', () => {
  it('create answers the legal name and what else is named', () => {
    expect(readClientCreate({ legalName: ' Acme ' })).toEqual({ legalName: 'Acme' })
    expect(readClientCreate({ legalName: 'Acme', city: 'Roma', tradingName: null })).toEqual({
      legalName: 'Acme',
      city: 'Roma',
      tradingName: null
    })
  })

  it('create refuses a blank legal name and a bad field', () => {
    expect(() => readClientCreate({ legalName: ' ' })).toThrow(BAD_USER_INPUT)
    expect(() => readClientCreate({ legalName: 'Acme', email: 'nope' })).toThrow(BAD_USER_INPUT)
  })

  it('update names nothing, or only what the input names', () => {
    expect(readClientUpdate({})).toEqual({})
    expect(readClientUpdate({ legalName: ' New ' })).toEqual({ legalName: 'New' })
    expect(readClientUpdate({ city: 'Roma', phone: null })).toEqual({ city: 'Roma', phone: null })
    expect(readClientUpdate({ legalName: 'New', city: ' ' })).toEqual({ legalName: 'New', city: null })
  })

  it('update refuses a null or blank legal name and a bad field', () => {
    expect(() => readClientUpdate({ legalName: null })).toThrow(BAD_USER_INPUT)
    expect(() => readClientUpdate({ legalName: '  ' })).toThrow(BAD_USER_INPUT)
    expect(() => readClientUpdate({ pec: 'nope' })).toThrow(BAD_USER_INPUT)
  })
})

describe('toClient and toClientNote', () => {
  const created = new Date('2026-11-28T10:00:00.123Z')
  const updated = new Date('2026-11-28T11:30:00.456Z')
  const archived = new Date('2026-11-28T12:00:00.789Z')
  const row = {
    id: '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000',
    legalName: 'Acme',
    ...Object.fromEntries(CLIENT_FIELD_NAMES.map((name) => [name, `${name}-value`])),
    archivedAt: archived,
    createdAt: created,
    updatedAt: updated
  } as unknown as Parameters<typeof toClient>[0]

  it('answers every column, the three dates as ISO text', () => {
    expect(toClient(row)).toEqual({
      ...row,
      archivedAt: '2026-11-28T12:00:00.789Z',
      createdAt: '2026-11-28T10:00:00.123Z',
      updatedAt: '2026-11-28T11:30:00.456Z'
    })
  })

  it('keeps an active client null', () => {
    expect(toClient({ ...row, archivedAt: null }).archivedAt).toBeNull()
  })

  it('shows a note with its client and its dates as ISO text, and no more', () => {
    expect(
      toClientNote({
        id: 'n1',
        idClient: 'c1',
        body: 'text',
        createdAt: created,
        updatedAt: updated,
        extra: 1
      } as unknown as Parameters<typeof toClientNote>[0])
    ).toEqual({
      id: 'n1',
      idClient: 'c1',
      body: 'text',
      createdAt: '2026-11-28T10:00:00.123Z',
      updatedAt: '2026-11-28T11:30:00.456Z'
    })
  })
})
