import { describe, expect, it } from 'vitest'

import { PAYMENT_TERMS_MAX, readPaymentTermsDays, readPriceCents } from '../../src/input/billing.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown

describe('readPriceCents', () => {
  it.each([[0], [1], [1500], [2_147_483_647]])('accepts %i', (cents) => {
    expect(readPriceCents(cents)).toBe(cents)
  })

  it.each([[-1], [-1500], [null]])('refuses %j', (cents) => {
    expect(() => readPriceCents(cents)).toThrow(BAD_USER_INPUT)
  })
})

describe('readPaymentTermsDays', () => {
  it('accepts 0 (on receipt) to 365', () => {
    expect(PAYMENT_TERMS_MAX).toBe(365)
    expect(readPaymentTermsDays(0)).toBe(0)
    expect(readPaymentTermsDays(30)).toBe(30)
    expect(readPaymentTermsDays(365)).toBe(365)
  })

  it.each([[-1], [366], [1000], [null]])('refuses %j', (days) => {
    expect(() => readPaymentTermsDays(days)).toThrow(BAD_USER_INPUT)
  })
})
