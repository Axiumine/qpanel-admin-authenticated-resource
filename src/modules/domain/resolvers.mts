import type { Database, DomainKind } from '@axiumine/qpanel-common/db/schema'
import { type Kysely, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'
import { utcDate, utcDateAfter } from '../../input/date.mts'
import { toAsciiSearch } from '../../input/dns.mts'
import { orNotFound, readId, readReferenceId } from '../../input/id.mts'
import { ifGiven } from '../../input/text.mts'
import {
  containing,
  dateFilter,
  type DayRangeArg,
  type FilterConditions,
  intFilter,
  type IntRangeArg,
  narrowByFilter,
  orderBySort,
  type Page,
  type PagingArgs,
  readPaging,
  readSearchPattern,
  readSort,
  type SortArg,
  type SortExpressions,
  textFilter
} from '../../lists/lists.mts'
import {
  type DomainCreateInput,
  type DomainUpdateInput,
  type LanDomainCreateInput,
  type LanDomainFieldsInput,
  readDomainCreate,
  readDomainFields,
  readLanDomainCreate,
  readLanDomainFields
} from './input.mts'
import { type DomainView, toDomain } from './model.mts'

/** The tables a domain query reads. */
type DomainTables = 'domain' | 'registrar' | 'client'

export type DomainSortField =
  'NAME' | 'REGISTRAR_NAME' | 'CLIENT_NAME' | 'EXPIRES_ON' | 'PRICE_CENTS' | 'CREATED_AT' | 'UPDATED_AT'

export interface DomainFilter {
  readonly name?: string | null
  readonly registrarName?: string | null
  readonly clientName?: string | null
  readonly expiresOn?: DayRangeArg | null
  readonly daysToExpiry?: IntRangeArg | null
  readonly priceCents?: IntRangeArg | null
}

export interface DomainsArgs extends PagingArgs {
  readonly search?: string | null
  readonly filter?: DomainFilter | null
  readonly sort?: readonly SortArg<DomainSortField>[] | null
  readonly idClient?: string | null
  readonly idRegistrar?: string | null
  readonly expiringWithinDays?: number | null
  /** The schema defaults it to `public`, so it is always there. */
  readonly kind: DomainKind
}

/** The most days ahead the expiry filter looks: ten years. */
export const EXPIRING_WITHIN_DAYS_MAX = 3650

/** What each sortable field orders by (`SortExpressions`). The two names are the ones a row answers: `registrarName` and `clientName`. */
const SORTS: SortExpressions<Database, DomainTables, DomainSortField> = {
  NAME: (eb) => eb.fn('lower', ['domain.name']),
  REGISTRAR_NAME: (eb) => eb.fn('lower', ['registrar.name']),
  CLIENT_NAME: (eb) => eb.fn('lower', ['client.legalName']),
  EXPIRES_ON: (eb) => eb.ref('domain.expiresOn'),
  PRICE_CENTS: (eb) => eb.ref('domain.priceCents'),
  CREATED_AT: (eb) => eb.ref('domain.createdAt'),
  UPDATED_AT: (eb) => eb.ref('domain.updatedAt')
}

/**
 * What each column filter keeps (`FilterConditions`). `name` is read as the search is, so that a name typed with non-ASCII characters
 * finds its A-label; `daysToExpiry` counts from `today`, as the column does. The difference of two `date`s is a whole number of days.
 */
function columnFilters(today: string): FilterConditions<Database, DomainTables, DomainFilter> {
  const name = containing<Database, DomainTables>((eb, pattern) => eb('domain.name', 'ilike', pattern))

  return {
    name: (raw) => name(toAsciiSearch(raw)),
    registrarName: textFilter((eb) => eb.ref('registrar.name')),
    clientName: textFilter((eb) => eb.ref('client.legalName')),
    expiresOn: dateFilter((eb) => eb.ref('domain.expiresOn')),
    daysToExpiry: intFilter((eb) => sql<number>`${eb.ref('domain.expiresOn')} - ${today}::date`),
    priceCents: intFilter((eb) => eb.ref('domain.priceCents'))
  }
}

const NAME_SORT: readonly SortArg<DomainSortField>[] = [{ field: 'NAME', direction: 'ASC' }]
/** What a list narrowed to the domains about to expire is ordered by when it names no sort: the soonest first. */
const EXPIRY_SORT: readonly SortArg<DomainSortField>[] = [{ field: 'EXPIRES_ON', direction: 'ASC' }]

/**
 * Every domain with the registrar and the client it points at, still to be narrowed and to have its columns chosen. Left joins:
 * a LAN website has no registrar, and may have no client.
 */
function domainsWithNames(db: Kysely<Database>) {
  return db
    .selectFrom('domain')
    .leftJoin('registrar', 'registrar.id', 'domain.idRegistrar')
    .leftJoin('client', 'client.id', 'domain.idClient')
}

/** The columns of a domain and the two names, the shape of `DomainRow`. */
function rowsOf(query: ReturnType<typeof domainsWithNames>) {
  return query.selectAll('domain').select(['registrar.name as registrarName', 'client.legalName as clientName'])
}

/** The domain `id` as GraphQL answers it, or `NOT_FOUND`. */
async function loadDomain(db: Kysely<Database>, id: string, now: number): Promise<DomainView> {
  const row = await rowsOf(domainsWithNames(db)).where('domain.id', '=', id).executeTakeFirst()

  return toDomain(orNotFound(row), now)
}

/** `expiringWithinDays`: 0 to 3650, or `BAD_USER_INPUT`. */
function readExpiringWithinDays(raw: number): number {
  if (raw < 0 || raw > EXPIRING_WITHIN_DAYS_MAX) throw new AppError('BAD_USER_INPUT')

  return raw
}

/**
 * `Query.domains`: a page of the domains of `kind` and the number of matches. The search matches the A-label name. `expiringWithinDays: n` keeps the
 * domains whose expiry is on or before today (UTC, from the injected clock) plus `n` days, the ones that have already expired
 * included, and orders them soonest first unless a sort is named. Ties are broken by id.
 */
export async function listDomains(_parent: unknown, args: DomainsArgs, { db, now }: RequestContext): Promise<Page<DomainView>> {
  const { limit, offset } = readPaging(args)
  const pattern = readSearchPattern(ifGiven(args.search, toAsciiSearch))
  const idClient = ifGiven(args.idClient, readReferenceId)
  const idRegistrar = ifGiven(args.idRegistrar, readReferenceId)
  const within = ifGiven(args.expiringWithinDays, readExpiringWithinDays)
  const instant = now()

  let matches = domainsWithNames(db)

  if (pattern !== undefined) matches = matches.where('domain.name', 'ilike', pattern)
  if (idClient !== undefined) matches = matches.where('domain.idClient', '=', idClient)
  if (idRegistrar !== undefined) matches = matches.where('domain.idRegistrar', '=', idRegistrar)
  if (within !== undefined) matches = matches.where('domain.expiresOn', '<=', utcDateAfter(instant, within))

  // The kind last, so that what the caller narrows by keeps its place in the statement.
  matches = narrowByFilter(matches, args.filter, columnFilters(utcDate(instant))).where('domain.kind', '=', args.kind)

  const sort = readSort(args.sort, within === undefined ? NAME_SORT : EXPIRY_SORT)

  const [rows, count] = await Promise.all([
    orderBySort(rowsOf(matches), sort, SORTS, 'domain.id').limit(limit).offset(offset).execute(),
    matches.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow()
  ])

  return { items: rows.map((row) => toDomain(row, instant)), total: Number(count.total) }
}

/** `Query.domain`. Its subdomains and their services are `Domain.subdomains`, read only when the query asks for them. */
export async function getDomain(_parent: unknown, args: { id: string }, { db, now }: RequestContext): Promise<DomainView> {
  return loadDomain(db, readId(args.id), now())
}

/** `Client.domains`: the domains and the LAN websites the client holds, by name. */
export async function listClientDomains(
  client: { id: string },
  _args: unknown,
  { db, now }: RequestContext
): Promise<DomainView[]> {
  const held = rowsOf(domainsWithNames(db)).where('domain.idClient', '=', client.id)
  const rows = await orderBySort(held, NAME_SORT, SORTS, 'domain.id').execute()
  const instant = now()

  return rows.map((row) => toDomain(row, instant))
}

/** `BAD_USER_INPUT` unless the registrar exists: a domain cannot name one that does not. */
async function requireRegistrar(db: Kysely<Database>, id: string): Promise<void> {
  const row = await db.selectFrom('registrar').select('id').where('id', '=', id).executeTakeFirst()

  if (row === undefined) throw new AppError('BAD_USER_INPUT')
}

/** `BAD_USER_INPUT` unless the client exists and is not archived: an archived client takes no new domain. */
async function requireOpenClient(db: Kysely<Database>, id: string): Promise<void> {
  const row = await db.selectFrom('client').select('archivedAt').where('id', '=', id).executeTakeFirst()

  if (row === undefined || row.archivedAt !== null) throw new AppError('BAD_USER_INPUT')
}

/**
 * `Mutation.createDomain`. A name already stored (any case, any form: the column is `citext` and holds the A-label) is the
 * database's unique violation, `CONFLICT`. The registrar and the client must exist, and the client must not be archived.
 */
export async function createDomain(
  _parent: unknown,
  args: { input: DomainCreateInput },
  { db, now }: RequestContext
): Promise<DomainView> {
  const values = readDomainCreate(args.input)

  await requireRegistrar(db, values.idRegistrar)
  await requireOpenClient(db, values.idClient)

  const row = await db.insertInto('domain').values(values).returning('id').executeTakeFirstOrThrow()

  return loadDomain(db, row.id, now())
}

/**
 * `Mutation.updateDomain`: sets what the input names on a public domain, `NOT_FOUND` for a LAN website. A named registrar must exist. A named client must exist and, when it is a
 * move (not the holder the domain has already), must not be archived: a domain of an archived client stays editable.
 * `updated_at` is always set (see `updateRegistrar`).
 */
export async function updateDomain(
  _parent: unknown,
  args: { id: string; input: DomainUpdateInput },
  { db, now }: RequestContext
): Promise<DomainView> {
  const id = readId(args.id)
  const values = readDomainFields(args.input)

  if (values.idRegistrar !== undefined) await requireRegistrar(db, values.idRegistrar)

  if (values.idClient !== undefined) {
    await requireOpenClientOnMove(db, id, 'public', values.idClient)
  }

  await setColumns(db, id, 'public', values)

  return loadDomain(db, id, now())
}

/** A move to another client is refused when that client is archived; `NOT_FOUND` unless `id` is a row of `kind`. */
async function requireOpenClientOnMove(db: Kysely<Database>, id: string, kind: DomainKind, idClient: string): Promise<void> {
  const current = orNotFound(
    await db.selectFrom('domain').select('idClient').where('id', '=', id).where('kind', '=', kind).executeTakeFirst()
  )

  if (current.idClient !== idClient) await requireOpenClient(db, idClient)
}

/** Writes `values` on the row `id` of `kind`, or `NOT_FOUND`. `updated_at` is always set. */
async function setColumns(
  db: Kysely<Database>,
  id: string,
  kind: DomainKind,
  values: ReturnType<typeof readDomainFields> | ReturnType<typeof readLanDomainFields>
): Promise<void> {
  orNotFound(
    await db
      .updateTable('domain')
      .set({ ...values, updatedAt: sql`now()` })
      .where('id', '=', id)
      .where('kind', '=', kind)
      .returning('id')
      .executeTakeFirst()
  )
}

/**
 * `Mutation.createLanDomain`. A client, when named, must exist and not be archived. The invoicing columns are written `null`,
 * because their defaults are a public domain's.
 */
export async function createLanDomain(
  _parent: unknown,
  args: { input: LanDomainCreateInput },
  { db, now }: RequestContext
): Promise<DomainView> {
  const values = readLanDomainCreate(args.input)

  if (typeof values.idClient === 'string') await requireOpenClient(db, values.idClient)

  const row = await db
    .insertInto('domain')
    .values({ ...values, kind: 'lan', invoiceFrequency: null, paymentTermsDays: null })
    .returning('id')
    .executeTakeFirstOrThrow()

  return loadDomain(db, row.id, now())
}

/** `Mutation.updateLanDomain`: as `updateDomain`, on a LAN website, whose client may also be taken away. */
export async function updateLanDomain(
  _parent: unknown,
  args: { id: string; input: LanDomainFieldsInput },
  { db, now }: RequestContext
): Promise<DomainView> {
  const id = readId(args.id)
  const values = readLanDomainFields(args.input)

  if (typeof values.idClient === 'string') await requireOpenClientOnMove(db, id, 'lan', values.idClient)

  await setColumns(db, id, 'lan', values)

  return loadDomain(db, id, now())
}

/** `Mutation.deleteDomain`: its subdomains, their services and their database links go with it (`ON DELETE CASCADE`). */
export async function deleteDomain(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('domain').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}

export const resolvers = {
  Query: { domains: listDomains, domain: getDomain },
  Mutation: { createDomain, updateDomain, createLanDomain, updateLanDomain, deleteDomain },
  Client: { domains: listClientDomains }
}
