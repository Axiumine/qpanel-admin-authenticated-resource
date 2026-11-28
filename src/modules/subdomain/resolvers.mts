import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import { type Kysely, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { orNotFound, readId } from '../../input/id.mts'
import { servicesOfSubdomains } from '../service/resolvers.mts'
import { readSubdomainCreate, readSubdomainUpdate, type SubdomainCreateInput, type SubdomainUpdateInput } from './input.mts'
import { type SubdomainView, toSubdomain } from './model.mts'

/**
 * `Domain.subdomains`: the subdomains of the domain by label, each with its services. **Two statements for the whole tree**, however
 * many subdomains the domain has: the subdomains, then the services of all of them at once.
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

/** The A-label name of a domain, or `NOT_FOUND`: a subdomain cannot be made under a domain that is not there. */
async function domainNameOf(db: Kysely<Database>, idDomain: string): Promise<string> {
  const row = await db.selectFrom('domain').select('name').where('id', '=', idDomain).executeTakeFirst()

  return orNotFound(row).name
}

/**
 * `Mutation.createSubdomain`. The domain must exist (`NOT_FOUND`: it is the parent, as for `addClientNote`), because the label is
 * checked against its name. A label already used under the domain is the unique violation: `CONFLICT`.
 */
export async function createSubdomain(
  _parent: unknown,
  args: { input: SubdomainCreateInput },
  { db }: RequestContext
): Promise<SubdomainView> {
  const idDomain = readId(args.input.idDomain)
  const domainName = await domainNameOf(db, idDomain)
  const row = await db
    .insertInto('subdomain')
    .values({ ...readSubdomainCreate(args.input, domainName), idDomain })
    .returningAll()
    .executeTakeFirstOrThrow()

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
