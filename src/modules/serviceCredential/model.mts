import type { ServiceCredentialKind, ServiceCredentialTable } from '@axiumine/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

/** A credential as GraphQL answers it. ⚠️ **No secret and no ciphertext**: only the id `revealSecret` takes. */
export interface ServiceCredentialView {
  readonly id: string
  readonly idService: string
  readonly kind: ServiceCredentialKind
  readonly label: string
  readonly url: string | null
  readonly username: string | null
  readonly secretId: string
  readonly notes: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export function toServiceCredential(row: Selectable<ServiceCredentialTable>): ServiceCredentialView {
  return {
    id: row.id,
    idService: row.idService,
    kind: row.kind,
    label: row.label,
    url: row.url,
    username: row.username,
    secretId: row.idSecret,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
