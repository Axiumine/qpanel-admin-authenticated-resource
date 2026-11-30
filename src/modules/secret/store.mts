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
 *
 * ⚠️ `value_changed_at` is the age of a password: the two writes of a value here set it, and nothing else may. A re-wrap of the
 * master key (qpanel-db-setup) changes no value and leaves it alone, which is why `updated_at`, bumped by every update, is not it.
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
    .values({ id, purpose, ...encryptSecret(ring, { id, purpose, plaintext }), valueChangedAt: sql`now()` })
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
    .set({ ...encryptSecret(ring, { ...secret, plaintext }), valueChangedAt: sql`now()`, updatedAt: sql`now()` })
    .where('id', '=', secret.id)
    .returning('id')
    .executeTakeFirstOrThrow()
}

/** Removes the secret `id`. Whatever pointed at it must already point elsewhere (the foreign key restricts). */
export async function deleteSecret(trx: Kysely<Database>, id: string): Promise<void> {
  await trx.deleteFrom('secret').where('id', '=', id).execute()
}

/** The password of a new owner (an account, an application user): a new secret for `password`, or no secret (`null`) when there is none. */
export async function storeNewPassword(
  trx: Kysely<Database>,
  ring: MasterKeyRing,
  purpose: SecretPurpose,
  password: string | undefined
): Promise<string | null> {
  return password === undefined ? null : await createSecret(trx, ring, purpose, password)
}

/** What an update does to the owner's pointer: nothing, or the id of the secret it now names (`null`: none). */
export interface SecretPointer {
  readonly idSecret?: string | null
}

/**
 * The owner's update with its password, in the owner's transaction, in the one order that keeps the pointer valid. `password`:
 * **absent** leaves the secret alone; a **string** is a new secret when the owner has none (the pointer then names it) or the same
 * row re-encrypted in place when it has one (the pointer does not move); **`null`** clears the pointer and only then deletes the
 * secret row. `update` writes the owner's row with the pointer it is given and answers it.
 */
export async function updateWithPassword<Row>(
  trx: Kysely<Database>,
  ring: MasterKeyRing,
  owner: { readonly purpose: SecretPurpose; readonly idSecret: string | null },
  password: string | null | undefined,
  update: (pointer: SecretPointer) => Promise<Row>
): Promise<Row> {
  return await updateWithSecrets(trx, ring, [{ ...owner, column: 'idSecret', value: password }], update)
}

/** One secret an owner's row points at through `column`, and what an update does with its value (as with a password above). */
export interface SecretChange<Column extends string> {
  readonly column: Column
  readonly purpose: SecretPurpose
  /** The secret the column names now, or `null`. */
  readonly idSecret: string | null
  readonly value: string | null | undefined
}

/** The columns an update writes: those whose pointer moves, and no other. */
export type SecretPointers<Column extends string> = Partial<Record<Column, string | null>>

/**
 * `updateWithPassword` for an owner with several secrets: each change is applied to its secret as a password is, the owner's row
 * is written once with the pointers that move, and the removed secrets are deleted after it.
 */
export async function updateWithSecrets<Column extends string, Row>(
  trx: Kysely<Database>,
  ring: MasterKeyRing,
  changes: readonly SecretChange<Column>[],
  update: (pointers: SecretPointers<Column>) => Promise<Row>
): Promise<Row> {
  const pointers: SecretPointers<Column> = {}

  // One statement at a time: a transaction has one connection.
  for (const change of changes) {
    const { idSecret } = await pointerAfter(trx, ring, change, change.value)

    if (idSecret !== undefined) pointers[change.column] = idSecret
  }

  const row = await update(pointers)

  for (const { idSecret, value } of changes) {
    if (value === null && idSecret !== null) await deleteSecret(trx, idSecret)
  }

  return row
}

async function pointerAfter(
  trx: Kysely<Database>,
  ring: MasterKeyRing,
  owner: { readonly purpose: SecretPurpose; readonly idSecret: string | null },
  password: string | null | undefined
): Promise<SecretPointer> {
  if (password === undefined) return {}

  if (password === null) return owner.idSecret === null ? {} : { idSecret: null }

  if (owner.idSecret === null) return { idSecret: await createSecret(trx, ring, owner.purpose, password) }

  await replaceSecret(trx, ring, { id: owner.idSecret, purpose: owner.purpose }, password)

  return {}
}
