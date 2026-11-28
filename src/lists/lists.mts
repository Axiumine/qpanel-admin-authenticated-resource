import { AppError } from '../errors/appError.mts'
import { readOptionalText } from '../input/text.mts'

/** The page a list answers when the caller names none, and the most it ever answers. */
export const DEFAULT_LIMIT = 25
export const MAX_LIMIT = 100

/** The longest search text. */
export const SEARCH_MAX = 200

export interface PagingArgs {
  readonly limit?: number | null
  readonly offset?: number | null
}

export interface Paging {
  readonly limit: number
  readonly offset: number
}

/** What every list answers: one page of rows and how many rows match in all. */
export interface Page<T> {
  readonly items: readonly T[]
  readonly total: number
}

/**
 * The page asked for. GraphQL's `Int` already guarantees a 32-bit integer and the schema gives the defaults, so what is left to
 * refuse is a limit outside 1 to 100 and a negative offset: `BAD_USER_INPUT` (an explicit `null` is the default, which a list whose
 * schema default is not 25 passes as `defaultLimit`).
 */
export function readPaging(args: PagingArgs, defaultLimit = DEFAULT_LIMIT): Paging {
  const limit = args.limit ?? defaultLimit
  const offset = args.offset ?? 0

  if (limit < 1 || limit > MAX_LIMIT || offset < 0) throw new AppError('BAD_USER_INPUT')

  return { limit, offset }
}

/**
 * The `ILIKE` pattern for a search text, or `undefined` for no search. The text is trimmed and matched anywhere in the column,
 * and `%`, `_` and the escape character `\` in it are escaped, so they match themselves and never act as wildcards.
 */
export function readSearchPattern(raw: string | null | undefined): string | undefined {
  const term = readOptionalText(raw ?? '', SEARCH_MAX)

  return term === null ? undefined : `%${term.replace(/[\\%_]/gu, '\\$&')}%`
}

/** What a `sort` argument holds: one of the module's own fields (a GraphQL enum, mapped to a column in code) and a direction. */
export interface SortArg<Field extends string> {
  readonly field: Field
  readonly direction: 'ASC' | 'DESC'
}
