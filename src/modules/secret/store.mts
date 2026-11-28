import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { MasterKeyRing } from '@thedoctorweb_agency/qpanel-common/encryption/masterKeyRing'
import { encryptSecret, type SecretPurpose } from '@thedoctorweb_agency/qpanel-common/encryption/secretCipher'
import { type Kysely, sql } from 'kysely'

/**
 * What the `secret` table holds, written through here and nowhere else: envelope encryption in the application (ADR-007), so the
 * database only ever sees ciphertext. Every function takes the transaction of the row that owns the secret: the secret and its
 * owner commit or roll back together.
 *
 * ⚠️ The plaintext is a parameter of these functions and goes no further than `encryptSecret`: it is not logged, not in an error,
 * not in a statement.
 */

/**
 * A new secret for `purpose`, encrypted under the ring's current master key, and its id. The id comes first (`uuidv7()` of the
 * database, the table's own default) because the ciphertext is bound to it: a ciphertext copied into another row fails its tag.
 */
export async function createSecret(
  trx: Kysely<Database>,
  ring: MasterKeyRing,
  purpose: SecretPurpose,
  plaintext: string
): Promise<string> {
  const { id } = await trx.selectNoFrom(sql<string>`uuidv7()`.as('id')).executeTakeFirstOrThrow()

  await trx
    .insertInto('secret')
    .values({ id, purpose, ...encryptSecret(ring, { id, purpose, plaintext }) })
    .execute()

  return id
}

/**
 * The new value of the secret `id`, encrypted **in place**: the same id and purpose, a fresh data key and fresh IVs from
 * `encryptSecret`, and the key version of the ring's current key. The row keeps its place, so whatever points at it stays valid.
 */
export async function replaceSecret(
  trx: Kysely<Database>,
  ring: MasterKeyRing,
  secret: { readonly id: string; readonly purpose: SecretPurpose },
  plaintext: string
): Promise<void> {
  await trx
    .updateTable('secret')
    .set({ ...encryptSecret(ring, { ...secret, plaintext }), updatedAt: sql`now()` })
    .where('id', '=', secret.id)
    .returning('id')
    .executeTakeFirstOrThrow()
}

/** Removes the secret `id`. Whatever pointed at it must already point elsewhere (the foreign key restricts). */
export async function deleteSecret(trx: Kysely<Database>, id: string): Promise<void> {
  await trx.deleteFrom('secret').where('id', '=', id).execute()
}
