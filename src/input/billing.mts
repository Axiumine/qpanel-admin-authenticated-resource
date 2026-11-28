import { AppError } from '../errors/appError.mts'

/** The longest payment term, in days (`payment_terms_days BETWEEN 0 AND 365`). */
export const PAYMENT_TERMS_MAX = 365

/**
 * A price in euro cents: an integer of at least 0. GraphQL's `Int` already guarantees an integer that fits the column, and `null`
 * (a field the column requires, named with no value) is refused as a negative one is.
 */
export function readPriceCents(raw: number | null): number {
  if (raw === null || raw < 0) throw new AppError('BAD_USER_INPUT')

  return raw
}

/** Days to pay an invoice: 0 (on receipt) to 365. */
export function readPaymentTermsDays(raw: number | null): number {
  if (raw === null || raw < 0 || raw > PAYMENT_TERMS_MAX) throw new AppError('BAD_USER_INPUT')

  return raw
}
