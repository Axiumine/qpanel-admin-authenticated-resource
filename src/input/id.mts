import { AppError } from '../errors/appError.mts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

/**
 * The id an operation was asked for, as the database will compare it. Every id of qPanel is a UUID, so a text that is not one
 * names no row: `NOT_FOUND`, which is also what the SPA shows for a mangled URL. (PostgreSQL would answer a malformed uuid with
 * an error of its own, and accepts spellings, with braces or without hyphens, that no client of this service sends.)
 */
export function readId(raw: string): string {
  if (!UUID.test(raw)) throw new AppError('NOT_FOUND')

  return raw
}

/** The row a lookup found, or `NOT_FOUND` when it found none (the row never was, or is gone). */
export function orNotFound<T>(row: T | undefined): T {
  if (row === undefined) throw new AppError('NOT_FOUND')

  return row
}
