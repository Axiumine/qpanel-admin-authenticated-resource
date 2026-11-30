import { AppError } from '../errors/appError.mts'
import type { ErrorCode } from '../errors/codes.mts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

function uuidOr(raw: string, code: ErrorCode): string {
  if (!UUID.test(raw)) throw new AppError(code)

  return raw
}

/**
 * The id an operation was asked for, as the database will compare it. Every id of qPanel is a UUID, so a text that is not one
 * names no row: `NOT_FOUND`, which is also what the SPA shows for a mangled URL. (PostgreSQL would answer a malformed uuid with
 * an error of its own, and accepts spellings, with braces or without hyphens, that no client of this service sends.)
 */
export function readId(raw: string): string {
  return uuidOr(raw, 'NOT_FOUND')
}

/**
 * An id that is part of an input or a filter (the registrar a domain names, the client a list is narrowed to), not the row the
 * operation is about. A text that is not a UUID is a mistake of the caller's input: `BAD_USER_INPUT`.
 */
export function readReferenceId(raw: string): string {
  return uuidOr(raw, 'BAD_USER_INPUT')
}

/** The row a lookup found, or `NOT_FOUND` when it found none (the row never was, or is gone). */
export function orNotFound<T>(row: T | undefined): T {
  if (row === undefined) throw new AppError('NOT_FOUND')

  return row
}

/** The row an id of an input names, or `BAD_USER_INPUT` when it names none. */
export function orBadReference<T>(row: T | undefined): T {
  if (row === undefined) throw new AppError('BAD_USER_INPUT')

  return row
}
