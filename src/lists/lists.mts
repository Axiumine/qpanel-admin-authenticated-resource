import type { Expression, ExpressionBuilder, SelectQueryBuilder, StringReference } from 'kysely'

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

/** One entry of a `sort` argument: one of the module's own fields (a GraphQL enum, mapped to a column in code) and a direction. */
export interface SortArg<Field extends string> {
  readonly field: Field
  readonly direction: 'ASC' | 'DESC'
}

/** One thing a list's query orders by. */
type SortExpression<DB, TB extends keyof DB> = (eb: ExpressionBuilder<DB, TB>) => Expression<unknown>

/**
 * What each sortable field of a list orders by: one expression of the list's query, or several that apply one after the other. It is
 * the one place a field becomes SQL, so no column name ever comes from input. Text is given in its lower-case form, so the order does
 * not depend on the database's collation (under `C` every capital sorts before every small letter).
 */
export type SortExpressions<DB, TB extends keyof DB, Field extends string> = Readonly<
  Record<Field, SortExpression<DB, TB> | readonly SortExpression<DB, TB>[]>
>

/**
 * The keys a list is ordered by, in the order they apply: the caller's, or `defaults` when the caller names none (an absent, `null`
 * or empty `sort`). A field named twice is `BAD_USER_INPUT`.
 */
export function readSort<Field extends string>(
  raw: readonly SortArg<Field>[] | null | undefined,
  defaults: readonly SortArg<Field>[]
): readonly SortArg<Field>[] {
  const named = raw ?? []

  if (new Set(named.map((key) => key.field)).size < named.length) throw new AppError('BAD_USER_INPUT')

  return named.length === 0 ? defaults : named
}

/** A direction as Kysely writes it; none is descending. */
function towards(direction: SortArg<string>['direction'] | undefined): 'asc' | 'desc' {
  return direction === 'ASC' ? 'asc' : 'desc'
}

/**
 * Orders `query` by the keys, one after the other, a row with no value after the others in either direction. The id decides between the
 * rows every key calls equal, in the direction of the last key, so a page never repeats or skips one. With no key at all the order is
 * the id alone, descending: newest first.
 */
export function orderBySort<DB, TB extends keyof DB, Row, Field extends string>(
  query: SelectQueryBuilder<DB, TB, Row>,
  keys: readonly SortArg<Field>[],
  expressions: SortExpressions<DB, TB, Field>,
  id: StringReference<DB, TB>
): SelectQueryBuilder<DB, TB, Row> {
  let ordered = query

  for (const key of keys) {
    for (const expression of [expressions[key.field]].flat()) {
      ordered = ordered.orderBy(expression, (order) => order[towards(key.direction)]().nullsLast())
    }
  }

  return ordered.orderBy(id, towards(keys.at(-1)?.direction))
}
