import { AppError } from '../../errors/appError.mts'
import { endOfUtcDate, readCalendarDate, startOfUtcDate } from '../../input/date.mts'
import { ifGiven, orInvalid, readOptionalText } from '../../input/text.mts'
import { AUDIT_ACTIONS } from './actions.mts'

/** The longest `entityType` and `entityId` a filter takes: the writers' own values are far shorter (`admin`, `secret`, a UUID, `1`). */
export const ENTITY_TYPE_MAX = 64
export const ENTITY_ID_MAX = 128

/** `YYYY-MM-DD` is ten characters. */
const DATE_MAX = 10

/** What `auditEvents(filter:)` receives. Every field is optional, and a blank text is as absent as `null`. */
export interface AuditEventFilterInput {
  readonly actions?: readonly string[] | null
  readonly entityType?: string | null
  readonly entityId?: string | null
  readonly from?: string | null
  readonly to?: string | null
}

/**
 * The filter as the query uses it. `from` is the instant the first day begins and `before` the instant the day after the last one begins
 * (`to` is inclusive, so a row of `to`'s own last second is in), both in UTC and both `Date`s: a time zone cannot move either.
 */
export interface AuditFilter {
  readonly actions?: readonly string[] | undefined
  readonly entityType?: string | undefined
  readonly entityId?: string | undefined
  readonly from?: Date | undefined
  readonly before?: Date | undefined
}

const KNOWN = new Set<string>(AUDIT_ACTIONS)

/** The distinct actions named, each exactly as the log spells it: `BAD_USER_INPUT` for one it does not know; none named is no filter. */
function readActions(raw: readonly string[]): readonly string[] | undefined {
  const actions = [...new Set(raw)]

  if (actions.some((action) => !KNOWN.has(action))) throw new AppError('BAD_USER_INPUT')

  return actions.length === 0 ? undefined : actions
}

/** A text filter: trimmed, at most `max` characters, `undefined` when nothing is left. */
function readText(raw: string, max: number): string | undefined {
  return readOptionalText(raw, max) ?? undefined
}

/** A `YYYY-MM-DD` date that exists, or `BAD_USER_INPUT`; a blank one is no filter. */
function readDate(raw: string): string | undefined {
  const text = readOptionalText(raw, DATE_MAX)

  return text === null ? undefined : orInvalid(readCalendarDate(text))
}

/**
 * Reads and validates `auditEvents`'s filter: the actions must be known, `entityType` and `entityId` are matched exactly (trimmed and
 * capped), and `from` and `to` are calendar dates in UTC, `to` included. `from` after `to` is `BAD_USER_INPUT`.
 */
export function readAuditFilter(input: AuditEventFilterInput | null | undefined): AuditFilter {
  const filter = input ?? {}
  const from = ifGiven(filter.from, readDate)
  const to = ifGiven(filter.to, readDate)

  // `ifGiven` rather than two `!== undefined` guards: `undefined > x` is false in JavaScript, so those guards would only be equivalent mutants
  const reversed = ifGiven(from, (start) => ifGiven(to, (end) => start > end))

  if (reversed === true) throw new AppError('BAD_USER_INPUT')

  return {
    actions: ifGiven(filter.actions, readActions),
    entityType: ifGiven(filter.entityType, (raw) => readText(raw, ENTITY_TYPE_MAX)),
    entityId: ifGiven(filter.entityId, (raw) => readText(raw, ENTITY_ID_MAX)),
    from: ifGiven(from, startOfUtcDate),
    before: ifGiven(to, endOfUtcDate)
  }
}
