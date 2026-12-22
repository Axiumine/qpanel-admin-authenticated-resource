import type { Database } from '@axiumine/qpanel-common/db/schema'
import { type Kysely, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'
import { orNotFound, readId } from '../../input/id.mts'
import { type Page, type PagingArgs, readPaging, readSearchPattern } from '../../lists/lists.mts'
import { updateWithSecrets } from '../secret/store.mts'
import {
  checkKind,
  readIdentityIds,
  readSshKeyCreate,
  readSshKeyUpdate,
  type SshKeyCreateInput,
  type SshKeyFieldsInput
} from './input.mts'
import { keySecretChanges, type KeySecretPurposes, storeKeySecrets } from './keySecrets.mts'
import { type SshIdentityView, type SshUserView, toSshIdentity, toSshUser } from './model.mts'
import { identities } from './query.mts'

const PURPOSES: KeySecretPurposes = {
  privateKey: 'ssh_identity.private_key',
  passphrase: 'ssh_identity.passphrase',
  pin: 'ssh_identity.pin'
}

export interface SshIdentitiesArgs extends PagingArgs {
  readonly search?: string | null
}

/** One identity with its number of users, or `NOT_FOUND`. */
async function readIdentity(db: Kysely<Database>, id: string): Promise<SshIdentityView> {
  return toSshIdentity(orNotFound(await identities(db).where('sshIdentity.id', '=', id).executeTakeFirst()))
}

/** `Query.sshIdentities`: by label (ignoring case), then id. */
export async function listSshIdentities(
  _parent: unknown,
  args: SshIdentitiesArgs,
  { db }: RequestContext
): Promise<Page<SshIdentityView>> {
  const { limit, offset } = readPaging(args)
  const pattern = readSearchPattern(args.search)
  let page = identities(db)
  let matches = db.selectFrom('sshIdentity')

  if (pattern !== undefined) {
    page = page.where('sshIdentity.label', 'ilike', pattern)
    matches = matches.where('label', 'ilike', pattern)
  }

  const [rows, count] = await Promise.all([
    page
      .orderBy((eb) => eb.fn('lower', ['sshIdentity.label']))
      .orderBy('sshIdentity.id')
      .limit(limit)
      .offset(offset)
      .execute(),
    matches.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow()
  ])

  return { items: rows.map(toSshIdentity), total: Number(count.total) }
}

/** `Query.sshIdentity`. */
export async function getSshIdentity(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<SshIdentityView> {
  return await readIdentity(db, readId(args.id))
}

/** `Mutation.createSshIdentity`: the row and its secrets in one transaction. A label taken is `CONFLICT`. */
export async function createSshIdentity(
  _parent: unknown,
  args: { input: SshKeyCreateInput },
  { db, masterKeyRing }: RequestContext
): Promise<SshIdentityView> {
  const { values, secrets } = readSshKeyCreate(args.input)

  return await db.transaction().execute(async (trx) => {
    const pointers = await storeKeySecrets(trx, masterKeyRing, PURPOSES, secrets)
    const row = await trx
      .insertInto('sshIdentity')
      .values({ ...values, ...pointers })
      .returningAll()
      .executeTakeFirstOrThrow()

    return toSshIdentity({ ...row, userCount: 0 })
  })
}

/** `Mutation.updateSshIdentity`, as `updateSshKey`. */
export async function updateSshIdentity(
  _parent: unknown,
  args: { id: string; input: SshKeyFieldsInput },
  { db, masterKeyRing }: RequestContext
): Promise<SshIdentityView> {
  const id = readId(args.id)
  const { values, secrets } = readSshKeyUpdate(args.input)

  return await db.transaction().execute(async (trx) => {
    // ⚠️ Locked from this read to the commit: the secret pointers decide what happens to the secrets (see `updateDbAccount`).
    const current = orNotFound(
      await trx
        .selectFrom('sshIdentity')
        .select(['kind', 'idPrivateKeySecret', 'idPassphraseSecret', 'idPinSecret'])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst()
    )

    checkKind(current.kind, values, secrets)

    await updateWithSecrets(
      trx,
      masterKeyRing,
      keySecretChanges(PURPOSES, current, secrets),
      async (pointers) =>
        await trx
          .updateTable('sshIdentity')
          .set({ ...values, ...pointers, updatedAt: sql`now()` })
          .where('id', '=', id)
          .returning('id')
          .executeTakeFirstOrThrow()
    )

    return await readIdentity(trx, id)
  })
}

/** `Mutation.deleteSshIdentity`. One a user has is the database's restrict violation: `CONFLICT`. Its secrets go with it. */
export async function deleteSshIdentity(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('sshIdentity').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}

/**
 * `Mutation.setSshUserIdentities`: the user's links are replaced. The user's row is written first, so it is held to the commit
 * and two writes of one user's list take turns. An id that names no identity is `BAD_USER_INPUT`, and nothing changes.
 */
export async function setSshUserIdentities(
  _parent: unknown,
  args: { idSshUser: string; idIdentities: readonly string[] },
  { db }: RequestContext
): Promise<SshUserView> {
  const idSshUser = readId(args.idSshUser)
  const ids = readIdentityIds(args.idIdentities)

  return await db.transaction().execute(async (trx) => {
    const user = orNotFound(
      await trx
        .updateTable('sshUser')
        .set({ updatedAt: sql`now()` })
        .where('id', '=', idSshUser)
        .returningAll()
        .executeTakeFirst()
    )

    await trx.deleteFrom('sshUserIdentity').where('idSshUser', '=', idSshUser).execute()

    // `values ()` and `in ()` are not SQL.
    if (ids.length > 0) {
      const known = await trx.selectFrom('sshIdentity').select('id').where('id', 'in', ids).execute()

      if (known.length !== ids.length) throw new AppError('BAD_USER_INPUT')

      await trx
        .insertInto('sshUserIdentity')
        .values(ids.map((idSshIdentity) => ({ idSshUser, idSshIdentity })))
        .execute()
    }

    return toSshUser(user)
  })
}
