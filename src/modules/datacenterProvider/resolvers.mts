import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { SecretPurpose } from '@axiumine/qpanel-common/encryption/secretCipher'
import { type Kysely, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { orNotFound, readId } from '../../input/id.mts'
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
import { storeNewPassword, updateWithPassword } from '../secret/store.mts'
import {
  type DatacenterProviderCreateInput,
  type DatacenterProviderUpdateInput,
  readDatacenterProviderCreate,
  readDatacenterProviderUpdate
} from './input.mts'
import { type DatacenterProviderView, toDatacenterProvider } from './model.mts'

/** What the password of a datacenter provider is stored for (`SECRET_PURPOSES` of qpanel-common). It is part of what the ciphertext is bound to. */
const PASSWORD_PURPOSE: SecretPurpose = 'datacenter_provider.password'

export type DatacenterProviderSortField = 'NAME' | 'WEBSITE_URL' | 'USERNAME' | 'HAS_PASSWORD' | 'CREATED_AT' | 'UPDATED_AT'

export interface DatacenterProviderFilter {
  readonly name?: string | null
  readonly websiteUrl?: string | null
  readonly username?: string | null
  readonly hasPassword?: boolean | null
  readonly createdAt?: DayRangeArg | null
}

export interface DatacenterProvidersArgs extends PagingArgs {
  readonly search?: string | null
  readonly filter?: DatacenterProviderFilter | null
  readonly sort?: readonly SortArg<DatacenterProviderSortField>[] | null
}

/** What each sortable field orders by (`SortExpressions`). */
const SORTS: SortExpressions<Database, 'datacenterProvider', DatacenterProviderSortField> = {
  NAME: (eb) => eb.fn('lower', ['name']),
  WEBSITE_URL: (eb) => eb.fn('lower', ['websiteUrl']),
  USERNAME: (eb) => eb.fn('lower', ['username']),
  // Whether there is one, false first: nothing of the password itself is read.
  HAS_PASSWORD: (eb) => eb('idSecret', 'is not', null),
  CREATED_AT: (eb) => eb.ref('createdAt'),
  UPDATED_AT: (eb) => eb.ref('updatedAt')
}

/** What each column filter keeps (`FilterConditions`). Of the password only whether there is one. */
const FILTERS: FilterConditions<Database, 'datacenterProvider', DatacenterProviderFilter> = {
  name: textFilter((eb) => eb.ref('name')),
  websiteUrl: textFilter((eb) => eb.ref('websiteUrl')),
  username: textFilter((eb) => eb.ref('username')),
  hasPassword: presenceFilter((eb) => eb.ref('idSecret')),
  createdAt: instantFilter((eb) => eb.ref('createdAt'))
}

const DEFAULT_SORT: readonly SortArg<DatacenterProviderSortField>[] = [{ field: 'NAME', direction: 'ASC' }]

/** The providers the search matches (all of them without one), still to be counted or selected. */
function matching(db: Kysely<Database>, pattern: string | undefined) {
  const providers = db.selectFrom('datacenterProvider')

  return pattern === undefined
    ? providers
    : providers.where((eb) =>
        eb.or([eb('name', 'ilike', pattern), eb('websiteUrl', 'ilike', pattern), eb('username', 'ilike', pattern)])
      )
}

/** `Query.datacenterProviders`: a page and the number of matches. Ties are broken by id. */
export async function listDatacenterProviders(
  _parent: unknown,
  args: DatacenterProvidersArgs,
  { db }: RequestContext
): Promise<Page<DatacenterProviderView>> {
  const { limit, offset } = readPaging(args)
  const matches = narrowByFilter(matching(db, readSearchPattern(args.search)), args.filter, FILTERS)
  const sort = readSort(args.sort, DEFAULT_SORT)

  const [rows, count] = await Promise.all([
    orderBySort(matches.selectAll(), sort, SORTS, 'id').limit(limit).offset(offset).execute(),
    matches.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow()
  ])

  return { items: rows.map(toDatacenterProvider), total: Number(count.total) }
}

/** `Query.datacenterProvider`. */
export async function getDatacenterProvider(
  _parent: unknown,
  args: { id: string },
  { db }: RequestContext
): Promise<DatacenterProviderView> {
  const id = readId(args.id)
  const row = await db.selectFrom('datacenterProvider').selectAll().where('id', '=', id).executeTakeFirst()

  return toDatacenterProvider(orNotFound(row))
}

/**
 * `Mutation.createDatacenterProvider`. A password is encrypted and stored with the provider in one transaction. A taken name is the
 * database's unique violation, which classifies as `CONFLICT`.
 */
export async function createDatacenterProvider(
  _parent: unknown,
  args: { input: DatacenterProviderCreateInput },
  { db, masterKeyRing }: RequestContext
): Promise<DatacenterProviderView> {
  const { values, password } = readDatacenterProviderCreate(args.input)

  const row = await db.transaction().execute(async (trx) => {
    const idSecret = await storeNewPassword(trx, masterKeyRing, PASSWORD_PURPOSE, password)

    return await trx
      .insertInto('datacenterProvider')
      .values({ ...values, idSecret })
      .returningAll()
      .executeTakeFirstOrThrow()
  })

  return toDatacenterProvider(row)
}

/**
 * `Mutation.updateDatacenterProvider`: sets what the input names, in one transaction. The password: **absent** leaves it alone; a
 * **string** is encrypted and stored (a new secret when the provider has none, the same row re-encrypted in place when it has one);
 * **`null`** removes it. `updated_at` is always set (see `updateRegistrar`).
 */
export async function updateDatacenterProvider(
  _parent: unknown,
  args: { id: string; input: DatacenterProviderUpdateInput },
  { db, masterKeyRing }: RequestContext
): Promise<DatacenterProviderView> {
  const id = readId(args.id)
  const { values, password } = readDatacenterProviderUpdate(args.input)

  return await db.transaction().execute(async (trx) => {
    // ⚠️ The provider stays locked from this read to the commit: its secret pointer decides what happens to the password, and a
    // second update that acted on the same pointer would leave a secret with no owner, or keep a password it was told to remove.
    const current = orNotFound(
      await trx.selectFrom('datacenterProvider').select('idSecret').where('id', '=', id).forUpdate().executeTakeFirst()
    )
    const row = await updateWithPassword(
      trx,
      masterKeyRing,
      { purpose: PASSWORD_PURPOSE, idSecret: current.idSecret },
      password,
      async (pointer) =>
        await trx
          .updateTable('datacenterProvider')
          .set({ ...values, ...pointer, updatedAt: sql`now()` })
          .where('id', '=', id)
          .returningAll()
          .executeTakeFirstOrThrow()
    )

    return toDatacenterProvider(row)
  })
}

/**
 * `Mutation.deleteDatacenterProvider`: the provider's secret goes with it (the migration's `AFTER DELETE` trigger). A provider a
 * datacenter still names is the database's restrict violation: `CONFLICT`.
 */
export async function deleteDatacenterProvider(
  _parent: unknown,
  args: { id: string },
  { db }: RequestContext
): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('datacenterProvider').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}

export const resolvers = {
  Query: { datacenterProviders: listDatacenterProviders, datacenterProvider: getDatacenterProvider },
  Mutation: { createDatacenterProvider, updateDatacenterProvider, deleteDatacenterProvider }
}
