import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { MasterKeyRing } from '@thedoctorweb_agency/qpanel-common/encryption/masterKeyRing'
import { type Kysely, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { orNotFound, readId } from '../../input/id.mts'
import { storeNewPassword, updateWithSecrets } from '../secret/store.mts'
import {
  checkKind,
  readSshKeyCreate,
  readSshKeyUpdate,
  type SshKeyCreate,
  type SshKeyCreateInput,
  type SshKeyFieldsInput
} from './input.mts'
import { type SshKeyView, toSshKey } from './model.mts'

/** The key's row and its secrets, in the caller's transaction. */
export async function insertSshKey(
  trx: Kysely<Database>,
  ring: MasterKeyRing,
  idSshUser: string,
  { values, secrets }: SshKeyCreate
): Promise<SshKeyView> {
  const idPrivateKeySecret = await storeNewPassword(trx, ring, 'ssh_key.private_key', secrets.privateKey)
  const idPassphraseSecret = await storeNewPassword(trx, ring, 'ssh_key.passphrase', secrets.passphrase)
  const idPinSecret = await storeNewPassword(trx, ring, 'ssh_key.pin', secrets.pin)
  const row = await trx
    .insertInto('sshKey')
    .values({ ...values, idSshUser, idPrivateKeySecret, idPassphraseSecret, idPinSecret })
    .returningAll()
    .executeTakeFirstOrThrow()

  return toSshKey(row)
}

/** `Mutation.createSshKey`. The user must exist (`NOT_FOUND`: it is the parent). A label the user already has is `CONFLICT`. */
export async function createSshKey(
  _parent: unknown,
  args: { idSshUser: string; input: SshKeyCreateInput },
  { db, masterKeyRing }: RequestContext
): Promise<SshKeyView> {
  const idSshUser = readId(args.idSshUser)
  const write = readSshKeyCreate(args.input)

  orNotFound(await db.selectFrom('sshUser').select('id').where('id', '=', idSshUser).executeTakeFirst())

  return await db.transaction().execute(async (trx) => await insertSshKey(trx, masterKeyRing, idSshUser, write))
}

/** `Mutation.updateSshKey`: sets what the input names, as far as the key's kind allows; the kind stays. */
export async function updateSshKey(
  _parent: unknown,
  args: { id: string; input: SshKeyFieldsInput },
  { db, masterKeyRing }: RequestContext
): Promise<SshKeyView> {
  const id = readId(args.id)
  const { values, secrets } = readSshKeyUpdate(args.input)

  return await db.transaction().execute(async (trx) => {
    // ⚠️ Locked from this read to the commit: the secret pointers decide what happens to the secrets (see `updateDbAccount`).
    const current = orNotFound(
      await trx
        .selectFrom('sshKey')
        .select(['kind', 'idPrivateKeySecret', 'idPassphraseSecret', 'idPinSecret'])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst()
    )

    checkKind(current.kind, values, secrets)

    const row = await updateWithSecrets(
      trx,
      masterKeyRing,
      [
        {
          column: 'idPrivateKeySecret',
          purpose: 'ssh_key.private_key',
          idSecret: current.idPrivateKeySecret,
          value: secrets.privateKey
        },
        {
          column: 'idPassphraseSecret',
          purpose: 'ssh_key.passphrase',
          idSecret: current.idPassphraseSecret,
          value: secrets.passphrase
        },
        { column: 'idPinSecret', purpose: 'ssh_key.pin', idSecret: current.idPinSecret, value: secrets.pin }
      ],
      async (pointers) =>
        await trx
          .updateTable('sshKey')
          .set({ ...values, ...pointers, updatedAt: sql`now()` })
          .where('id', '=', id)
          .returningAll()
          .executeTakeFirstOrThrow()
    )

    return toSshKey(row)
  })
}

/** `Mutation.deleteSshKey`: its secrets go with it (the migration's `AFTER DELETE` trigger). */
export async function deleteSshKey(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('sshKey').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}
