import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { MasterKeyRing } from '@axiumine/qpanel-common/encryption/masterKeyRing'
import type { SecretPurpose } from '@axiumine/qpanel-common/encryption/secretCipher'
import type { Kysely } from 'kysely'

import { type SecretChange, storeNewPassword } from '../secret/store.mts'
import type { SshKeySecrets } from './input.mts'

/**
 * The three secrets of a key, whoever holds it: a user's own key or a shared identity. Each has its purpose, which the
 * ciphertext is bound to.
 */
export type KeySecretPurposes = Readonly<SshKeySecrets<SecretPurpose>>

/** The columns that name them, in `ssh_key` and in `ssh_identity`. */
export type KeySecretColumn = 'idPrivateKeySecret' | 'idPassphraseSecret' | 'idPinSecret'

export type KeySecretIds = Readonly<Record<KeySecretColumn, string | null>>

/** The secrets of a new key, stored in the caller's transaction, and the ids its row takes. */
export async function storeKeySecrets(
  trx: Kysely<Database>,
  ring: MasterKeyRing,
  purposes: KeySecretPurposes,
  secrets: SshKeySecrets<string | undefined>
): Promise<KeySecretIds> {
  // One statement at a time: a transaction has one connection.
  const idPrivateKeySecret = await storeNewPassword(trx, ring, purposes.privateKey, secrets.privateKey)
  const idPassphraseSecret = await storeNewPassword(trx, ring, purposes.passphrase, secrets.passphrase)
  const idPinSecret = await storeNewPassword(trx, ring, purposes.pin, secrets.pin)

  return { idPrivateKeySecret, idPassphraseSecret, idPinSecret }
}

/** What an update does with the secrets of the row that names `current`, for `updateWithSecrets`. */
export function keySecretChanges(
  purposes: KeySecretPurposes,
  current: KeySecretIds,
  secrets: SshKeySecrets
): SecretChange<KeySecretColumn>[] {
  return [
    {
      column: 'idPrivateKeySecret',
      purpose: purposes.privateKey,
      idSecret: current.idPrivateKeySecret,
      value: secrets.privateKey
    },
    {
      column: 'idPassphraseSecret',
      purpose: purposes.passphrase,
      idSecret: current.idPassphraseSecret,
      value: secrets.passphrase
    },
    { column: 'idPinSecret', purpose: purposes.pin, idSecret: current.idPinSecret, value: secrets.pin }
  ]
}
