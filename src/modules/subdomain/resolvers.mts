import type { Database } from '@axiumine/qpanel-common/db/schema'
import { type Kysely, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'
import { orNotFound, readId } from '../../input/id.mts'
import { servicesOfSubdomains } from '../service/resolvers.mts'
import { createContents } from './contents.mts'
import {
  readSubdomainContents,
  readSubdomainCreate,
  readSubdomainUpdate,
  type SubdomainCreateInput,
  type SubdomainUpdateInput
} from './input.mts'
import { type SubdomainView, toSubdomain } from './model.mts'

/**
 * `Domain.subdomains`: the subdomains of the domain by label, each with its services. **One statement per level for the whole tree**,
 * however many subdomains the domain has: the subdomains, then the services of all of them at once, then the servers those name.
 */
export async function listSubdomains(
  domain: { id: string; name: string },
  _args: unknown,
  { db }: RequestContext
): Promise<SubdomainView[]> {
  const rows = await db
    .selectFrom('subdomain')
    .selectAll()
    .where('idDomain', '=', domain.id)
    .orderBy('label')
    .orderBy('id')
    .execute()

  if (rows.length === 0) return []

  const services = await servicesOfSubdomains(
    db,
    rows.map((row) => row.id)
  )

  return rows.map((row) => ({
    ...toSubdomain(row, domain.name),
    services: services.filter((service) => service.idSubdomain === row.id)
  }))
}

/** The A-label name and the kind of a domain, or `NOT_FOUND`: a subdomain cannot be made under a domain that is not there. */
async function parentDomain(db: Kysely<Database>, idDomain: string) {
  return orNotFound(await db.selectFrom('domain').select(['name', 'kind']).where('id', '=', idDomain).executeTakeFirst())
}

/**
 * `Mutation.createSubdomain`: the subdomain and everything it is given (services, links to database users, new users and their
 * databases), **in one transaction**. The domain must exist (`NOT_FOUND`: it is the parent, as for `addClientNote`), because the
 * label is checked against its name. Every field is validated before the transaction opens, but what only the database knows. A
 * label already used under the domain is the unique violation, `CONFLICT`, as is any other name or endpoint already taken.
 */
export async function createSubdomain(
  _parent: unknown,
  args: { input: SubdomainCreateInput },
  { db, masterKeyRing }: RequestContext
): Promise<SubdomainView> {
  const idDomain = readId(args.input.idDomain)
  const { name: domainName, kind } = await parentDomain(db, idDomain)
  const values = readSubdomainCreate(args.input, domainName)
  const contents = readSubdomainContents(args.input)

  // A LAN website has no invoicing, and neither have its services (ADR-111).
  if (kind === 'lan' && contents.services.some((service) => typeof service.priceCents === 'number')) {
    throw new AppError('BAD_USER_INPUT')
  }

  const row = await db.transaction().execute(async (trx) => {
    const made = await trx
      .insertInto('subdomain')
      .values({ ...values, idDomain })
      .returningAll()
      .executeTakeFirstOrThrow()

    await createContents(trx, masterKeyRing, made.id, contents)

    return made
  })

  return toSubdomain(row, domainName)
}

/**
 * `Mutation.updateSubdomain`: sets what the input names. A subdomain stays under its domain, whose name the label is checked against.
 * `updated_at` is always set (see `updateRegistrar`).
 */
export async function updateSubdomain(
  _parent: unknown,
  args: { id: string; input: SubdomainUpdateInput },
  { db }: RequestContext
): Promise<SubdomainView> {
  const id = readId(args.id)
  const current = orNotFound(
    await db
      .selectFrom('subdomain')
      .innerJoin('domain', 'domain.id', 'subdomain.idDomain')
      .select('domain.name as domainName')
      .where('subdomain.id', '=', id)
      .executeTakeFirst()
  )
  const values = readSubdomainUpdate(args.input, current.domainName)
  const row = await db
    .updateTable('subdomain')
    .set({ ...values, updatedAt: sql`now()` })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirst()

  return toSubdomain(orNotFound(row), current.domainName)
}

/** `Mutation.deleteSubdomain`: its services and its database links go with it (`ON DELETE CASCADE`). */
export async function deleteSubdomain(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('subdomain').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}

export const resolvers = {
  Mutation: { createSubdomain, updateSubdomain, deleteSubdomain },
  Domain: { subdomains: listSubdomains }
}
