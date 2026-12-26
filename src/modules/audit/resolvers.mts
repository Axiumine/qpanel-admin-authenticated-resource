import type { Database } from '@axiumine/qpanel-common/db/schema'
import { sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import {
  containing,
  type FilterConditions,
  instantFilter,
  narrowByFilter,
  orderBySort,
  type Page,
  type PagingArgs,
  readPaging,
  readSort,
  type SortArg,
  type SortExpressions,
  textFilter
} from '../../lists/lists.mts'
import { AUDIT_ACTIONS } from './actions.mts'
import { type AuditEventFilterInput, type AuditFilter, readAuditFilter } from './input.mts'
import { type AuditEventView, toAuditEvent } from './model.mts'

/** The page `auditEvents` answers when the caller names no limit (the schema's default as well). */
export const AUDIT_DEFAULT_LIMIT = 50

export type AuditEventSortField = 'OCCURRED_AT' | 'ACTION' | 'ENTITY' | 'IP'

export interface AuditEventsArgs extends PagingArgs {
  readonly filter?: AuditEventFilterInput | null
  readonly sort?: readonly SortArg<AuditEventSortField>[] | null
}

/**
 * What each sortable field orders by (`SortExpressions`). `ENTITY` is the entity's type and then its id; `IP` is the `inet` column, so
 * addresses are in the order of addresses and not of their text.
 */
const SORTS: SortExpressions<Database, 'auditEvent', AuditEventSortField> = {
  OCCURRED_AT: (eb) => eb.ref('occurredAt'),
  ACTION: (eb) => eb.fn('lower', ['action']),
  ENTITY: [(eb) => eb.fn('lower', ['entityType']), (eb) => eb.fn('lower', ['entityId'])],
  IP: (eb) => eb.ref('ip')
}

/** The filters of the table's columns among the fields of the filter. */
type ColumnFilter = Pick<AuditEventFilterInput, 'action' | 'about' | 'ip' | 'occurredAt'>

/**
 * What each column filter keeps (`FilterConditions`). `about` matches what the About column shows, the entity's type and then its id;
 * `ip` the address without its netmask.
 */
const COLUMN_FILTERS: FilterConditions<Database, 'auditEvent', ColumnFilter> = {
  action: textFilter((eb) => eb.ref('action')),
  about: containing(
    (eb, pattern) => sql<boolean>`concat_ws(' ', ${eb.ref('entityType')}, ${eb.ref('entityId')}) ilike ${pattern}`
  ),
  ip: textFilter((eb) => eb.fn('host', ['ip'])),
  occurredAt: instantFilter((eb) => eb.ref('occurredAt'))
}

/** The rows a filter keeps, still to be counted or selected. Every condition is a parameter: nothing typed reaches the SQL text. */
function matching(db: RequestContext['db'], filter: AuditFilter) {
  let matches = db.selectFrom('auditEvent')

  if (filter.actions !== undefined) matches = matches.where('action', 'in', filter.actions)
  if (filter.entityType !== undefined) matches = matches.where('entityType', '=', filter.entityType)
  if (filter.entityId !== undefined) matches = matches.where('entityId', '=', filter.entityId)
  if (filter.from !== undefined) matches = matches.where('occurredAt', '>=', filter.from)
  if (filter.before !== undefined) matches = matches.where('occurredAt', '<', filter.before)

  return matches
}

/**
 * `Query.auditEvents`: a page of the log and how many rows the filter keeps. With no `sort` it is newest first by the identity column,
 * which is insertion order and the primary key (no index to add, and no two rows tie); with one, the identity breaks the ties. Reading
 * the log writes no audit row, and there is no operation that changes it: the app role cannot `UPDATE` or `DELETE` the table anyway.
 */
export async function listAuditEvents(
  _parent: unknown,
  args: AuditEventsArgs,
  { db }: RequestContext
): Promise<Page<AuditEventView>> {
  const { limit, offset } = readPaging(args, AUDIT_DEFAULT_LIMIT)
  const matches = narrowByFilter(matching(db, readAuditFilter(args.filter)), args.filter, COLUMN_FILTERS)
  const sort = readSort(args.sort, [])

  const [rows, count] = await Promise.all([
    orderBySort(matches.selectAll(), sort, SORTS, 'id').limit(limit).offset(offset).execute(),
    matches.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow()
  ])

  return { items: rows.map(toAuditEvent), total: Number(count.total) }
}

/** `Query.auditActions`: the actions the filter takes, for the SPA's list. */
export function listAuditActions(): string[] {
  return [...AUDIT_ACTIONS]
}

export const resolvers = { Query: { auditEvents: listAuditEvents, auditActions: listAuditActions } }
