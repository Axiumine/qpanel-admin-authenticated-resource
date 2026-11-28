import { describe, expect, it } from 'vitest'

import {
  PORT_MAX,
  readPort,
  readServiceBilling,
  readServiceCreate,
  readServiceFields,
  readServiceName,
  readServiceUpdate
} from '../../src/modules/service/input.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown

describe('readPort', () => {
  it.each([[1], [22], [443], [8080], [65_535]])('accepts %i', (port) => {
    expect(PORT_MAX).toBe(65_535)
    expect(readPort(port)).toBe(port)
  })

  it.each([[0], [-1], [65_536], [100_000]])('refuses %i', (port) => {
    expect(() => readPort(port)).toThrow(BAD_USER_INPUT)
  })
})

describe('readServiceName', () => {
  it('answers the trimmed name, 1 to 100 characters', () => {
    expect(readServiceName('  nginx ')).toBe('nginx')
    expect(readServiceName('x'.repeat(100))).toHaveLength(100)
  })

  it.each([
    ['null', null],
    ['nothing', ''],
    ['blanks', '   '],
    ['101 characters', 'x'.repeat(101)],
    ['a NUL', 'a\u0000b']
  ])('refuses %s', (_label, raw) => {
    expect(() => readServiceName(raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readServiceBilling', () => {
  it('answers nothing when the input names none of the three', () => {
    expect(readServiceBilling({})).toBeUndefined()
    expect(readServiceBilling({ name: 'x', port: 1, notes: 'n' })).toBeUndefined()
  })

  it('answers the three, validated, when all are set', () => {
    expect(readServiceBilling({ priceCents: 0, invoiceFrequency: 'one_off', paymentTermsDays: 0 })).toEqual({
      priceCents: 0,
      invoiceFrequency: 'one_off',
      paymentTermsDays: 0
    })
    expect(readServiceBilling({ priceCents: 1000, invoiceFrequency: 'monthly', paymentTermsDays: 365 })).toEqual({
      priceCents: 1000,
      invoiceFrequency: 'monthly',
      paymentTermsDays: 365
    })
  })

  it.each([
    ['all three null', { priceCents: null, invoiceFrequency: null, paymentTermsDays: null }],
    ['one null, the others absent', { priceCents: null }],
    ['the frequency null, the others absent', { invoiceFrequency: null }],
    ['the terms null, the others absent', { paymentTermsDays: null }]
  ])('clears the group for %s', (_label, input) => {
    expect(readServiceBilling(input)).toEqual({ priceCents: null, invoiceFrequency: null, paymentTermsDays: null })
  })

  it.each([
    ['a price alone', { priceCents: 1000 }],
    ['a frequency alone', { invoiceFrequency: 'monthly' as const }],
    ['terms alone', { paymentTermsDays: 30 }],
    ['a price and a frequency', { priceCents: 1000, invoiceFrequency: 'monthly' as const }],
    ['a price and terms', { priceCents: 1000, paymentTermsDays: 30 }],
    ['a frequency and terms', { invoiceFrequency: 'monthly' as const, paymentTermsDays: 30 }],
    ['a price with a null frequency', { priceCents: 1000, invoiceFrequency: null, paymentTermsDays: 30 }],
    ['a price with null terms', { priceCents: 1000, invoiceFrequency: 'monthly' as const, paymentTermsDays: null }],
    [
      'a null price with a frequency and terms',
      { priceCents: null, invoiceFrequency: 'monthly' as const, paymentTermsDays: 30 }
    ],
    ['a negative price', { priceCents: -1, invoiceFrequency: 'monthly' as const, paymentTermsDays: 30 }],
    ['terms of 366 days', { priceCents: 1, invoiceFrequency: 'monthly' as const, paymentTermsDays: 366 }],
    ['negative terms', { priceCents: 1, invoiceFrequency: 'monthly' as const, paymentTermsDays: -1 }]
  ])('refuses %s', (_label, input) => {
    expect(() => readServiceBilling(input)).toThrow(BAD_USER_INPUT)
  })
})

describe('readServiceFields', () => {
  it('writes only the columns the input names', () => {
    expect(readServiceFields({})).toStrictEqual({})
    expect(readServiceFields({ port: 443 })).toStrictEqual({ port: 443 })
    expect(readServiceFields({ notes: 'n' })).toStrictEqual({ notes: 'n' })
  })

  it('clears the port and the notes with null, and the notes with a blank text', () => {
    expect(readServiceFields({ port: null })).toEqual({ port: null })
    expect(readServiceFields({ notes: null })).toEqual({ notes: null })
    expect(readServiceFields({ notes: '  ' })).toEqual({ notes: null })
  })

  it('validates the port, the notes and the billing group', () => {
    expect(
      readServiceFields({ port: 8080, notes: ' n ', priceCents: 5, invoiceFrequency: 'annual', paymentTermsDays: 60 })
    ).toEqual({ port: 8080, notes: 'n', priceCents: 5, invoiceFrequency: 'annual', paymentTermsDays: 60 })
    expect(() => readServiceFields({ port: 0 })).toThrow(BAD_USER_INPUT)
    expect(() => readServiceFields({ notes: 'x'.repeat(10_001) })).toThrow(BAD_USER_INPUT)
    expect(() => readServiceFields({ priceCents: 5 })).toThrow(BAD_USER_INPUT)
  })
})

describe('readServiceCreate and readServiceUpdate', () => {
  it('create always has the name, and leaves out what it is not given', () => {
    expect(readServiceCreate({ name: ' nginx ' })).toEqual({ name: 'nginx' })
    expect(readServiceCreate({ name: 'redis', port: 6379, notes: null })).toEqual({ name: 'redis', port: 6379, notes: null })
    expect(() => readServiceCreate({ name: ' ' })).toThrow(BAD_USER_INPUT)
  })

  it('update has the name only when the input names it', () => {
    expect(readServiceUpdate({})).toEqual({})
    expect(readServiceUpdate({ name: ' api ', port: null })).toEqual({ name: 'api', port: null })
    expect(() => readServiceUpdate({ name: null })).toThrow(BAD_USER_INPUT)
    expect(() => readServiceUpdate({ name: '' })).toThrow(BAD_USER_INPUT)
  })
})
