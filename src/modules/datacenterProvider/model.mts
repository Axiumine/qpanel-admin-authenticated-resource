import type { DatacenterProviderTable } from '@axiumine/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

/**
 * The datacenter provider as GraphQL answers it. ⚠️ **No password, no ciphertext, no hash**: `hasPassword` says whether one is
 * stored and `secretId` is what `revealSecret` takes. The plaintext is answered by that one mutation and by nothing else.
 */
export interface DatacenterProviderView {
  readonly id: string
  readonly name: string
  readonly websiteUrl: string | null
  readonly username: string | null
  readonly hasPassword: boolean
  readonly secretId: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export function toDatacenterProvider(row: Selectable<DatacenterProviderTable>): DatacenterProviderView {
  return {
    id: row.id,
    name: row.name,
    websiteUrl: row.websiteUrl,
    username: row.username,
    hasPassword: row.idSecret !== null,
    secretId: row.idSecret,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
