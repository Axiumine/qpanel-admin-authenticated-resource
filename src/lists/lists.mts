import type { Expression, ExpressionBuilder, SelectQueryBuilder, SqlBool, StringReference } from 'kysely'

import { AppError } from '../errors/appError.mts'
import { endOfUtcDate, readCalendarDate, startOfUtcDate } from '../input/date.mts'
import { orInvalid, readOptionalText } from '../input/text.mts'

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

// The filters of a list: one condition for each field of its `filter` argument that narrows it, all of them applying together with
// the search and the other arguments. Like a sort, a filter names no column: a module says in code what each field compares, and
// every value of the caller reaches PostgreSQL as a parameter. No condition is ever on a secret.

/** A range of calendar days in UTC, `YYYY-MM-DD`, both included. Either end may be left out. */
export interface DayRangeArg {
  readonly from?: string | null
  readonly to?: string | null
}

/** A range of whole numbers, both ends included. Either may be left out. */
export interface IntRangeArg {
  readonly min?: number | null
  readonly max?: number | null
}

/** One condition of a list's query. */
type Condition<DB, TB extends keyof DB> = (eb: ExpressionBuilder<DB, TB>) => Expression<SqlBool>

/** What a filter compares: a column of the list's query, or an expression of it. */
type Compared<DB, TB extends keyof DB> = (eb: ExpressionBuilder<DB, TB>) => Expression<unknown>

/** What the value of one filter field makes of the list, or `undefined` for a value that narrows nothing (a blank text). */
type Narrowing<DB, TB extends keyof DB, Value> = (value: Value) => Condition<DB, TB> | undefined

/** What each field of a list's `filter` keeps. */
export type FilterConditions<DB, TB extends keyof DB, Filter> = {
  readonly [Field in keyof Filter]-?: Narrowing<DB, TB, NonNullable<Filter[Field]>>
}

/** `query` with the condition of every field the filter gives. An absent or `null` filter or field narrows nothing. */
export function narrowByFilter<DB, TB extends keyof DB, Row, Filter extends object>(
  query: SelectQueryBuilder<DB, TB, Row>,
  filter: Filter | null | undefined,
  conditions: FilterConditions<DB, TB, Filter>
): SelectQueryBuilder<DB, TB, Row> {
  let narrowed = query

  for (const field of Object.keys(conditions) as (keyof Filter)[]) {
    const value = filter?.[field]

    if (value === null || value === undefined) continue

    const condition = conditions[field](value)

    if (condition !== undefined) narrowed = narrowed.where(condition)
  }

  return narrowed
}

/** A text filter: the pattern of `readSearchPattern` handed to `matches`, and nothing for a blank text. */
export function containing<DB, TB extends keyof DB>(
  matches: (eb: ExpressionBuilder<DB, TB>, pattern: string) => Expression<SqlBool>
): Narrowing<DB, TB, string> {
  return (raw) => {
    const pattern = readSearchPattern(raw)

    return pattern === undefined ? undefined : (eb) => matches(eb, pattern)
  }
}

/** Keeps the rows where one of the texts contains what is typed, ignoring case. */
export function textFilter<DB, TB extends keyof DB>(...texts: Compared<DB, TB>[]): Narrowing<DB, TB, string> {
  return containing((eb, pattern) => eb.or(texts.map((text) => eb(text(eb), 'ilike', pattern))))
}

/** Keeps the rows that have exactly this value: an enum's. */
export function equalFilter<DB, TB extends keyof DB, Value>(column: Compared<DB, TB>): Narrowing<DB, TB, Value> {
  return (value) => (eb) => eb(column(eb), '=', value)
}

/** `true` keeps the rows that have a value, `false` those that have none. */
export function presenceFilter<DB, TB extends keyof DB>(column: Compared<DB, TB>): Narrowing<DB, TB, boolean> {
  return (present) => (eb) => eb(column(eb), present ? 'is not' : 'is', null)
}

/** `YYYY-MM-DD` is ten characters. */
const DATE_MAX = 10

/** A `YYYY-MM-DD` date that exists, or `BAD_USER_INPUT`; an absent or blank one is no date. */
export function readDay(raw: string | null | undefined): string | undefined {
  const text = readOptionalText(raw ?? '', DATE_MAX)

  return text === null ? undefined : orInvalid(readCalendarDate(text))
}

/** The conditions on the two ends of a range, or `undefined` when neither end is given. */
function between<DB, TB extends keyof DB, From, To>(
  column: Compared<DB, TB>,
  from: From | undefined,
  to: To | undefined,
  upTo: '<' | '<='
): Condition<DB, TB> | undefined {
  if (from === undefined && to === undefined) return undefined

  return (eb) =>
    eb.and([
      ...(from === undefined ? [] : [eb(column(eb), '>=', from)]),
      ...(to === undefined ? [] : [eb(column(eb), upTo, to)])
    ])
}

/** Keeps the rows of a `date` column inside the range of days. */
export function dateFilter<DB, TB extends keyof DB>(column: Compared<DB, TB>): Narrowing<DB, TB, DayRangeArg> {
  return (range) => between(column, readDay(range.from), readDay(range.to), '<=')
}

/** Keeps the rows of an instant (`timestamptz`) that fall on a day of the range, in UTC: `to`'s last instant is in. */
export function instantFilter<DB, TB extends keyof DB>(column: Compared<DB, TB>): Narrowing<DB, TB, DayRangeArg> {
  return (range) => {
    const from = readDay(range.from)
    const to = readDay(range.to)

    return between(
      column,
      from === undefined ? undefined : startOfUtcDate(from),
      to === undefined ? undefined : endOfUtcDate(to),
      '<'
    )
  }
}

/** Keeps the rows whose number is inside the range. A row with no value is outside every range. */
export function intFilter<DB, TB extends keyof DB>(column: Compared<DB, TB>): Narrowing<DB, TB, IntRangeArg> {
  return (range) => between(column, range.min ?? undefined, range.max ?? undefined, '<=')
}
