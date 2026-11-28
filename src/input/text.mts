import { AppError } from '../errors/appError.mts'

/**
 * The one reader of a free-text argument: trimmed, and `null` when nothing is left (an empty form field means "no value").
 * `BAD_USER_INPUT` for a text over `max` characters (UTF-16 code units, which is what the SPA's zod `max` counts too) and for a
 * NUL character, which PostgreSQL refuses in `text` (it would otherwise be a masked 500).
 */
export function readOptionalText(raw: string, max: number): string | null {
  const text = raw.trim()

  if (text === '') return null

  if (text.length > max || text.includes('\u0000')) throw new AppError('BAD_USER_INPUT')

  return text
}

/** `readOptionalText` for a value the column requires: a blank one is `BAD_USER_INPUT` as well. */
export function readRequiredText(raw: string, max: number): string {
  const text = readOptionalText(raw, max)

  if (text === null) throw new AppError('BAD_USER_INPUT')

  return text
}

/** `value`, or `BAD_USER_INPUT` when a normaliser answered `null` (it found the text malformed). */
export function orInvalid<T>(value: T | null): T {
  if (value === null) throw new AppError('BAD_USER_INPUT')

  return value
}
