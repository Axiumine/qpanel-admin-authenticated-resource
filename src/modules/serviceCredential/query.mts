import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'

import { type ServiceCredentialView, toServiceCredential } from './model.mts'

/**
 * The credentials of these services, by label (ignoring case), then id: one statement for any number of services. Never called
 * with none (`in ()` is not SQL).
 */
export async function credentialsOfServices(
  db: Kysely<Database>,
  idServices: readonly string[]
): Promise<ServiceCredentialView[]> {
  const rows = await db
    .selectFrom('serviceCredential')
    .selectAll()
    .where('idService', 'in', idServices)
    .orderBy((eb) => eb.fn('lower', ['label']))
    .orderBy('id')
    .execute()

  return rows.map(toServiceCredential)
}
