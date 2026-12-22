import type { SecretPurpose } from '@axiumine/qpanel-common/encryption/secretCipher'
import { sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { orNotFound, readId } from '../../input/id.mts'
import { createSecret, updateWithPassword } from '../secret/store.mts'
import {
  readServiceCredentialCreate,
  readServiceCredentialUpdate,
  type ServiceCredentialCreateInput,
  type ServiceCredentialFieldsInput
} from './input.mts'
import { type ServiceCredentialView, toServiceCredential } from './model.mts'
import { credentialsOfServices } from './query.mts'

const PURPOSE: SecretPurpose = 'service_credential.secret'

/**
 * `Service.credentials`. A service read through `Domain.subdomains` carries them (read once for the whole domain); one that
 * comes out of a mutation asks for its own.
 */
export async function listServiceCredentials(
  service: { id: string; credentials?: readonly ServiceCredentialView[] },
  _args: unknown,
  { db }: RequestContext
): Promise<readonly ServiceCredentialView[]> {
  return service.credentials ?? credentialsOfServices(db, [service.id])
}

/**
 * `Mutation.createServiceCredential`. The service must exist (`NOT_FOUND`: it is the parent). The secret and the credential are
 * one transaction: a label the service already has is `CONFLICT`, and nothing is left behind.
 */
export async function createServiceCredential(
  _parent: unknown,
  args: { idService: string; input: ServiceCredentialCreateInput },
  { db, masterKeyRing }: RequestContext
): Promise<ServiceCredentialView> {
  const idService = readId(args.idService)
  const { values, secret } = readServiceCredentialCreate(args.input)

  orNotFound(await db.selectFrom('service').select('id').where('id', '=', idService).executeTakeFirst())

  return await db.transaction().execute(async (trx) => {
    const idSecret = await createSecret(trx, masterKeyRing, PURPOSE, secret)
    const row = await trx
      .insertInto('serviceCredential')
      .values({ ...values, idService, idSecret })
      .returningAll()
      .executeTakeFirstOrThrow()

    return toServiceCredential(row)
  })
}

/** `Mutation.updateServiceCredential`: sets what the input names; a new secret is re-encrypted in place. */
export async function updateServiceCredential(
  _parent: unknown,
  args: { id: string; input: ServiceCredentialFieldsInput },
  { db, masterKeyRing }: RequestContext
): Promise<ServiceCredentialView> {
  const id = readId(args.id)
  const { values, secret } = readServiceCredentialUpdate(args.input)

  return await db.transaction().execute(async (trx) => {
    // ⚠️ Locked from this read to the commit: two updates of one credential take turns over its secret.
    const current = orNotFound(
      await trx.selectFrom('serviceCredential').select('idSecret').where('id', '=', id).forUpdate().executeTakeFirst()
    )
    const row = await updateWithPassword(
      trx,
      masterKeyRing,
      { purpose: PURPOSE, idSecret: current.idSecret },
      secret,
      // The pointer never moves: a credential keeps the one secret it was made with.
      async () =>
        await trx
          .updateTable('serviceCredential')
          .set({ ...values, updatedAt: sql`now()` })
          .where('id', '=', id)
          .returningAll()
          .executeTakeFirstOrThrow()
    )

    return toServiceCredential(row)
  })
}

/** `Mutation.deleteServiceCredential`: its secret goes with it (the migration's trigger). */
export async function deleteServiceCredential(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('serviceCredential').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}

export const resolvers = {
  Mutation: { createServiceCredential, updateServiceCredential, deleteServiceCredential },
  Service: { credentials: listServiceCredentials }
}
