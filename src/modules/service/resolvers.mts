import type { Database, ServiceTable } from '@axiumine/qpanel-common/db/schema'
import { type Kysely, type Selectable, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'
import { orNotFound, readId } from '../../input/id.mts'
import { requireServers, serversById } from '../server/query.mts'
import { credentialsOfServices } from '../serviceCredential/query.mts'
import { readServiceCreate, readServiceUpdate, type ServiceCreateInput, type ServiceUpdateInput } from './input.mts'
import { type ServiceView, toService } from './model.mts'

/** The rows as GraphQL answers them, their servers read in one statement for all of them (none when no row names one). */
async function withServers(db: Kysely<Database>, rows: readonly Selectable<ServiceTable>[]): Promise<ServiceView[]> {
  const servers = await serversById(
    db,
    rows.flatMap((row) => (row.idServer === null ? [] : [row.idServer]))
  )

  return rows.map((row) => toService(row, servers))
}

/** One row as GraphQL answers it. */
async function withServer(db: Kysely<Database>, row: Selectable<ServiceTable>): Promise<ServiceView> {
  const servers = await serversById(db, row.idServer === null ? [] : [row.idServer])

  return toService(row, servers)
}

/**
 * The services of these subdomains, by name (lower case) and id, each with its server and its credentials: **one statement for the
 * services, one for their servers and one for their credentials, for any number of subdomains**, which is how a tree read stays at
 * one query per level. The caller never passes an
 * empty list (`in ()` is not SQL).
 */
export async function servicesOfSubdomains(db: Kysely<Database>, idSubdomains: readonly string[]): Promise<ServiceView[]> {
  const rows = await db
    .selectFrom('service')
    .selectAll()
    .where('idSubdomain', 'in', idSubdomains)
    .orderBy((eb) => eb.fn('lower', ['name']))
    .orderBy('id')
    .execute()

  if (rows.length === 0) return []

  const services = await withServers(db, rows)
  const credentials = await credentialsOfServices(
    db,
    rows.map((row) => row.id)
  )

  return services.map((service) => ({
    ...service,
    credentials: credentials.filter((credential) => credential.idService === service.id)
  }))
}

/**
 * `Subdomain.services`. A subdomain read through `Domain.subdomains` already carries its services (read once for the whole
 * domain); one that comes out of a mutation does not, and asks for its own.
 */
export async function listServices(
  subdomain: { id: string; services?: readonly ServiceView[] },
  _args: unknown,
  { db }: RequestContext
): Promise<readonly ServiceView[]> {
  return subdomain.services ?? servicesOfSubdomains(db, [subdomain.id])
}

/** The subdomains of the LAN websites, still to be narrowed: a service of one has no invoicing (ADR-111). */
function lanSubdomains(db: Kysely<Database>) {
  return db
    .selectFrom('subdomain')
    .innerJoin('domain', 'domain.id', 'subdomain.idDomain')
    .select('subdomain.id')
    .where('domain.kind', '=', 'lan')
}

/**
 * `Mutation.createService`. The subdomain must exist (`NOT_FOUND`: it is the parent, as for `addClientNote`), and a named server too
 * (`BAD_USER_INPUT`). A name already used in the subdomain, or a server, host and port already taken, is a unique violation:
 * `CONFLICT`. The three billing fields come together or not at all, and a LAN website's service takes none (`BAD_USER_INPUT`).
 */
export async function createService(
  _parent: unknown,
  args: { input: ServiceCreateInput },
  { db }: RequestContext
): Promise<ServiceView> {
  const idSubdomain = readId(args.input.idSubdomain)
  const values = readServiceCreate(args.input)

  orNotFound(await db.selectFrom('subdomain').select('id').where('id', '=', idSubdomain).executeTakeFirst())

  if (typeof values.priceCents === 'number') {
    const lan = await lanSubdomains(db).where('subdomain.id', '=', idSubdomain).executeTakeFirst()

    if (lan !== undefined) throw new AppError('BAD_USER_INPUT')
  }

  await requireServers(db, [values])

  const row = await db
    .insertInto('service')
    .values({ ...values, idSubdomain })
    .returningAll()
    .executeTakeFirstOrThrow()

  return await withServer(db, row)
}

/**
 * `Mutation.updateService`: sets what the input names; a price on a LAN website's service is `BAD_USER_INPUT`. `updated_at` is
 * always set (see `updateRegistrar`).
 */
export async function updateService(
  _parent: unknown,
  args: { id: string; input: ServiceUpdateInput },
  { db }: RequestContext
): Promise<ServiceView> {
  const id = readId(args.id)
  const values = readServiceUpdate(args.input)

  if (typeof values.priceCents === 'number') {
    const lan = await lanSubdomains(db)
      .innerJoin('service', 'service.idSubdomain', 'subdomain.id')
      .where('service.id', '=', id)
      .executeTakeFirst()

    if (lan !== undefined) throw new AppError('BAD_USER_INPUT')
  }

  await requireServers(db, [values])

  const row = await db
    .updateTable('service')
    .set({ ...values, updatedAt: sql`now()` })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirst()

  return await withServer(db, orNotFound(row))
}

/** `Mutation.deleteService`. */
export async function deleteService(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('service').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}

export const resolvers = {
  Mutation: { createService, updateService, deleteService },
  Subdomain: { services: listServices }
}
