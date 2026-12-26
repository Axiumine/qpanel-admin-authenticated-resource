import type { Database } from '@axiumine/qpanel-common/db/schema'
import { type Kysely, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { orNotFound, readId } from '../../input/id.mts'
import { readRequiredText } from '../../input/text.mts'
import {
  type DayRangeArg,
  type FilterConditions,
  instantFilter,
  narrowByFilter,
  orderBySort,
  type Page,
  type PagingArgs,
  presenceFilter,
  readPaging,
  readSearchPattern,
  readSort,
  type SortArg,
  type SortExpressions,
  textFilter
} from '../../lists/lists.mts'
import { type ClientCreateInput, type ClientUpdateInput, readClientCreate, readClientUpdate } from './input.mts'
import { type ClientNoteView, type ClientView, toClient, toClientNote } from './model.mts'

export type ClientSortField = 'LEGAL_NAME' | 'TRADING_NAME' | 'CITY' | 'EMAIL' | 'STATUS' | 'CREATED_AT' | 'UPDATED_AT'

export interface ClientFilter {
  readonly legalName?: string | null
  readonly tradingName?: string | null
  readonly city?: string | null
  readonly email?: string | null
  readonly archived?: boolean | null
  readonly createdAt?: DayRangeArg | null
}

export interface ClientsArgs extends PagingArgs {
  readonly search?: string | null
  readonly filter?: ClientFilter | null
  readonly sort?: readonly SortArg<ClientSortField>[] | null
  readonly includeArchived?: boolean | null
}

/** The most a note's body may hold, and the least. */
export const NOTE_BODY_MAX = 10_000

/** What each sortable field orders by (`SortExpressions`). `STATUS` is "is archived", false first: ascending, the active clients come before the archived ones. */
const SORTS: SortExpressions<Database, 'client', ClientSortField> = {
  LEGAL_NAME: (eb) => eb.fn('lower', ['legalName']),
  TRADING_NAME: (eb) => eb.fn('lower', ['tradingName']),
  CITY: (eb) => eb.fn('lower', ['city']),
  EMAIL: (eb) => eb.fn('lower', ['email']),
  STATUS: (eb) => eb('archivedAt', 'is not', null),
  CREATED_AT: (eb) => eb.ref('createdAt'),
  UPDATED_AT: (eb) => eb.ref('updatedAt')
}

/** What each column filter keeps (`FilterConditions`). `archived` is the Status column: true is the archived clients. */
const FILTERS: FilterConditions<Database, 'client', ClientFilter> = {
  legalName: textFilter((eb) => eb.ref('legalName')),
  tradingName: textFilter((eb) => eb.ref('tradingName')),
  city: textFilter((eb) => eb.ref('city')),
  email: textFilter((eb) => eb.ref('email')),
  archived: presenceFilter((eb) => eb.ref('archivedAt')),
  createdAt: instantFilter((eb) => eb.ref('createdAt'))
}

const DEFAULT_SORT: readonly SortArg<ClientSortField>[] = [{ field: 'LEGAL_NAME', direction: 'ASC' }]

/**
 * The clients the search matches, archived ones only when asked for, still to be counted or selected.
 */
function matching(db: Kysely<Database>, pattern: string | undefined, includeArchived: boolean) {
  const active = includeArchived ? db.selectFrom('client') : db.selectFrom('client').where('archivedAt', 'is', null)

  return pattern === undefined
    ? active
    : active.where((eb) =>
        eb.or([
          eb('legalName', 'ilike', pattern),
          eb('tradingName', 'ilike', pattern),
          eb('vatNumber', 'ilike', pattern),
          eb('taxCode', 'ilike', pattern),
          eb('city', 'ilike', pattern),
          eb('email', 'ilike', pattern),
          eb('pec', 'ilike', pattern),
          eb('contactName', 'ilike', pattern),
          eb('contactEmail', 'ilike', pattern)
        ])
      )
}

/** `Query.clients`: a page and the number of matches. Ties are broken by id; a value-less row sorts last in either direction. */
export async function listClients(_parent: unknown, args: ClientsArgs, { db }: RequestContext): Promise<Page<ClientView>> {
  const { limit, offset } = readPaging(args)
  const searched = matching(db, readSearchPattern(args.search), args.includeArchived === true)
  const matches = narrowByFilter(searched, args.filter, FILTERS)
  const sort = readSort(args.sort, DEFAULT_SORT)

  const [rows, count] = await Promise.all([
    orderBySort(matches.selectAll(), sort, SORTS, 'id').limit(limit).offset(offset).execute(),
    matches.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow()
  ])

  return { items: rows.map(toClient), total: Number(count.total) }
}

/** `Query.client`. Its notes are `Client.notes`, read only when the query asks for them. */
export async function getClient(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<ClientView> {
  const id = readId(args.id)
  const row = await db.selectFrom('client').selectAll().where('id', '=', id).executeTakeFirst()

  return toClient(orNotFound(row))
}

/** `Client.notes`: newest first (the index of `client_note` is on this order), the id breaking a tie. */
export async function listNotes(client: { id: string }, _args: unknown, { db }: RequestContext): Promise<ClientNoteView[]> {
  const rows = await db
    .selectFrom('clientNote')
    .selectAll()
    .where('idClient', '=', client.id)
    .orderBy('createdAt', 'desc')
    .orderBy('id', 'desc')
    .execute()

  return rows.map(toClientNote)
}

/** `Mutation.createClient`. */
export async function createClient(
  _parent: unknown,
  args: { input: ClientCreateInput },
  { db }: RequestContext
): Promise<ClientView> {
  const row = await db.insertInto('client').values(readClientCreate(args.input)).returningAll().executeTakeFirstOrThrow()

  return toClient(row)
}

/** `Mutation.updateClient`: sets what the input names. `updated_at` is always set (see `updateRegistrar`). */
export async function updateClient(
  _parent: unknown,
  args: { id: string; input: ClientUpdateInput },
  { db }: RequestContext
): Promise<ClientView> {
  const id = readId(args.id)
  const values = readClientUpdate(args.input)
  const row = await db
    .updateTable('client')
    .set({ ...values, updatedAt: sql`now()` })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirst()

  return toClient(orNotFound(row))
}

/** `Mutation.archiveClient`: an archived client keeps the date it was first archived, so archiving twice changes nothing. */
export async function archiveClient(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<ClientView> {
  const id = readId(args.id)
  const row = await db
    .updateTable('client')
    .set((eb) => ({ archivedAt: eb.fn.coalesce('archivedAt', sql<Date>`now()`) }))
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirst()

  return toClient(orNotFound(row))
}

/** `Mutation.unarchiveClient`. */
export async function unarchiveClient(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<ClientView> {
  const id = readId(args.id)
  const row = await db.updateTable('client').set({ archivedAt: null }).where('id', '=', id).returningAll().executeTakeFirst()

  return toClient(orNotFound(row))
}

/** `Mutation.deleteClient`: its notes go with it; a client that holds domains is the database's restrict violation: `CONFLICT`. */
export async function deleteClient(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('client').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}

/**
 * `Mutation.addClientNote`. One statement that inserts from a `SELECT` of the client: a client that does not exist inserts no row,
 * which is `NOT_FOUND` with no race between a check and the insert.
 */
export async function addClientNote(
  _parent: unknown,
  args: { idClient: string; body: string },
  { db }: RequestContext
): Promise<ClientNoteView> {
  const idClient = readId(args.idClient)
  const body = readRequiredText(args.body, NOTE_BODY_MAX)
  const row = await db
    .insertInto('clientNote')
    .columns(['idClient', 'body'])
    .expression((eb) =>
      eb
        .selectFrom('client')
        .select(['id', sql<string>`${body}::text`.as('body')])
        .where('id', '=', idClient)
    )
    .returningAll()
    .executeTakeFirst()

  return toClientNote(orNotFound(row))
}

/** `Mutation.updateClientNote`. */
export async function updateClientNote(
  _parent: unknown,
  args: { id: string; body: string },
  { db }: RequestContext
): Promise<ClientNoteView> {
  const id = readId(args.id)
  const body = readRequiredText(args.body, NOTE_BODY_MAX)
  const row = await db
    .updateTable('clientNote')
    .set({ body, updatedAt: sql`now()` })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirst()

  return toClientNote(orNotFound(row))
}

/** `Mutation.deleteClientNote`. */
export async function deleteClientNote(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('clientNote').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}

export const resolvers = {
  Query: { clients: listClients, client: getClient },
  Mutation: {
    createClient,
    updateClient,
    archiveClient,
    unarchiveClient,
    deleteClient,
    addClientNote,
    updateClientNote,
    deleteClientNote
  },
  Client: { notes: listNotes }
}
