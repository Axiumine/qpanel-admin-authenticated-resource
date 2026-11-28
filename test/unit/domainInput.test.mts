import { describe, expect, it } from 'vitest'

import { readDomainCreate, readDomainFields, readDomainName, readExpiresOn } from '../../src/modules/domain/input.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown

const REGISTRAR = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
const CLIENT = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0002'

const REQUIRED = { name: 'example.com', idRegistrar: REGISTRAR, idClient: CLIENT, expiresOn: '2027-01-31', priceCents: 1500 }

describe('readDomainName', () => {
  it('answers the A-label form of what was typed, trimmed', () => {
    expect(readDomainName('  Müller.DE ')).toBe('xn--mller-kva.de')
    expect(readDomainName('example.com.')).toBe('example.com')
  })

  it.each([
    ['null', null],
    ['nothing', ''],
    ['blanks', '   '],
    ['one label', 'localhost'],
    ['a space inside', 'a b.com'],
    ['a NUL', 'a\u0000.com'],
    ['a very long text', `${'a.'.repeat(300)}com`]
  ])('refuses %s', (_label, raw) => {
    expect(() => readDomainName(raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readExpiresOn', () => {
  it('answers a calendar date, trimmed', () => {
    expect(readExpiresOn(' 2028-02-29 ')).toBe('2028-02-29')
  })

  it.each([
    ['null', null],
    ['nothing', ''],
    ['blanks', '  '],
    ['a date that is not real', '2026-02-29'],
    ['words', 'tomorrow'],
    ['a date and a time', '2026-01-01T00:00:00Z'],
    ['a very long text', `2026-01-01${' '.repeat(40)}x`]
  ])('refuses %s', (_label, raw) => {
    expect(() => readExpiresOn(raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readDomainFields', () => {
  it('writes only the columns the input names', () => {
    expect(readDomainFields({})).toStrictEqual({})
    expect(readDomainFields({ autoRenew: true })).toStrictEqual({ autoRenew: true })
    expect(readDomainFields({ notes: null })).toStrictEqual({ notes: null })
    expect(readDomainFields({ priceCents: 0 })).toStrictEqual({ priceCents: 0 })
    expect(readDomainFields({ invoiceFrequency: 'annual' })).toStrictEqual({ invoiceFrequency: 'annual' })
    expect(readDomainFields({ paymentTermsDays: 0 })).toStrictEqual({ paymentTermsDays: 0 })
  })

  it('validates and normalises every field', () => {
    expect(
      readDomainFields({
        name: 'MÜLLER.de',
        idRegistrar: REGISTRAR,
        idClient: CLIENT,
        expiresOn: '2027-12-31',
        priceCents: 0,
        invoiceFrequency: 'one_off',
        paymentTermsDays: 365,
        autoRenew: false,
        notes: '  renew in October  '
      })
    ).toEqual({
      name: 'xn--mller-kva.de',
      idRegistrar: REGISTRAR,
      idClient: CLIENT,
      expiresOn: '2027-12-31',
      priceCents: 0,
      invoiceFrequency: 'one_off',
      paymentTermsDays: 365,
      autoRenew: false,
      notes: 'renew in October'
    })
  })

  it('clears the notes with null or a blank text', () => {
    expect(readDomainFields({ notes: '   ' })).toEqual({ notes: null })
    expect(readDomainFields({ notes: null })).toEqual({ notes: null })
  })

  it('accepts notes of exactly 10000 characters and refuses one more', () => {
    expect(readDomainFields({ notes: 'x'.repeat(10_000) })).toEqual({ notes: 'x'.repeat(10_000) })
    expect(() => readDomainFields({ notes: 'x'.repeat(10_001) })).toThrow(BAD_USER_INPUT)
  })

  it.each([
    ['a null name', { name: null }],
    ['a blank name', { name: ' ' }],
    ['a name that is not a domain', { name: 'not a domain' }],
    ['a null registrar', { idRegistrar: null }],
    ['a registrar id that is not a UUID', { idRegistrar: 'nope' }],
    ['a null client', { idClient: null }],
    ['a client id that is not a UUID', { idClient: 'nope' }],
    ['a null date', { expiresOn: null }],
    ['a date that is not real', { expiresOn: '2026-02-30' }],
    ['a null price', { priceCents: null }],
    ['a negative price', { priceCents: -1 }],
    ['a null frequency', { invoiceFrequency: null }],
    ['a null term', { paymentTermsDays: null }],
    ['a term of 366 days', { paymentTermsDays: 366 }],
    ['a negative term', { paymentTermsDays: -1 }],
    ['a null auto-renew', { autoRenew: null }],
    ['notes with a NUL', { notes: 'a\u0000b' }]
  ])('refuses %s', (_label, input) => {
    expect(() => readDomainFields(input)).toThrow(BAD_USER_INPUT)
  })
})

describe('readDomainCreate', () => {
  it('keeps the five required columns and leaves out the ones with a default', () => {
    expect(readDomainCreate(REQUIRED)).toEqual({
      name: 'example.com',
      idRegistrar: REGISTRAR,
      idClient: CLIENT,
      expiresOn: '2027-01-31',
      priceCents: 1500
    })
  })

  it('adds what the input names besides', () => {
    expect(
      readDomainCreate({ ...REQUIRED, invoiceFrequency: 'monthly', paymentTermsDays: 0, autoRenew: true, notes: 'n' })
    ).toEqual({
      name: 'example.com',
      idRegistrar: REGISTRAR,
      idClient: CLIENT,
      expiresOn: '2027-01-31',
      priceCents: 1500,
      invoiceFrequency: 'monthly',
      paymentTermsDays: 0,
      autoRenew: true,
      notes: 'n'
    })
  })
})
