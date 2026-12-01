import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { MasterKeyRing } from '@thedoctorweb_agency/qpanel-common/encryption/masterKeyRing'
import { type Kysely, sql } from 'kysely'

import { orBadReference } from '../../input/id.mts'
import { storeNewPassword, updateWithSecrets } from '../secret/store.mts'
import type { SshLoginUpdate, SshLoginWrite } from './input.mts'

/** A way a user has: its id and the secrets it names. */
interface StoredLogin {
  readonly id: string
  readonly idPasswordSecret: string | null
  readonly idOtpSecret: string | null
}

/** A new way of the user in the place `position`, with its secrets, in the caller's transaction. */
export async function insertSshLogin(
  trx: Kysely<Database>,
  ring: MasterKeyRing,
  idSshUser: string,
  position: number,
  { values, secrets }: SshLoginWrite
): Promise<void> {
  const idPasswordSecret = await storeNewPassword(trx, ring, 'ssh_user.password', secrets.password ?? undefined)
  const idOtpSecret = await storeNewPassword(trx, ring, 'ssh_user.otp', secrets.otp ?? undefined)

  await trx
    .insertInto('sshLogin')
    .values({ ...values, idSshUser, position, idPasswordSecret, idOtpSecret })
    .execute()
}

/** The way `stored` rewritten in the place `position`: what the input names, each secret as `updateDbAccount`'s password. */
async function updateSshLogin(
  trx: Kysely<Database>,
  ring: MasterKeyRing,
  stored: StoredLogin,
  position: number,
  { values, secrets }: SshLoginWrite
): Promise<void> {
  await updateWithSecrets(
    trx,
    ring,
    [
      { column: 'idPasswordSecret', purpose: 'ssh_user.password', idSecret: stored.idPasswordSecret, value: secrets.password },
      { column: 'idOtpSecret', purpose: 'ssh_user.otp', idSecret: stored.idOtpSecret, value: secrets.otp }
    ],
    async (pointers) =>
      await trx
        .updateTable('sshLogin')
        .set({ ...values, ...pointers, position, updatedAt: sql`now()` })
        .where('id', '=', stored.id)
        .returning('id')
        .executeTakeFirstOrThrow()
  )
}

/**
 * The user's ways become `logins`, in order, in the caller's transaction. A way with an id rewrites the user's way of that id
 * (`BAD_USER_INPUT` when the user has none), which keeps the secrets and notes the input does not name. A way without one is
 * new. A way no entry names is deleted, and its secrets with it (the migration's `AFTER DELETE` trigger).
 *
 * ⚠️ The caller holds the user's row (`for update`) from before this read: the secret pointers read here decide what happens to
 * the secrets.
 */
export async function writeSshLogins(
  trx: Kysely<Database>,
  ring: MasterKeyRing,
  idSshUser: string,
  logins: readonly SshLoginUpdate[]
): Promise<void> {
  const rows = await trx
    .selectFrom('sshLogin')
    .select(['id', 'idPasswordSecret', 'idOtpSecret'])
    .where('idSshUser', '=', idSshUser)
    .execute()
  const byId = new Map(rows.map((row) => [row.id, row]))
  const writes = logins.map((way) => ({ way, stored: way.id === undefined ? undefined : orBadReference(byId.get(way.id)) }))
  const dropped = rows.filter((row) => !logins.some((way) => way.id === row.id)).map((row) => row.id)

  if (dropped.length > 0) await trx.deleteFrom('sshLogin').where('id', 'in', dropped).execute()

  // One statement at a time: a transaction has one connection. A place is unique at the commit, so ways can change places.
  for (const [position, { way, stored }] of writes.entries()) {
    if (stored === undefined) await insertSshLogin(trx, ring, idSshUser, position, way)
    else await updateSshLogin(trx, ring, stored, position, way)
  }
}
