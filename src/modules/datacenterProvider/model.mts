import type { DatacenterProviderTable } from '@axiumine/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

import { toDataUrl } from '../registrar/icon.mts'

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
  /** `data:<mime>;base64,...`, or `null` when the provider has no logo. */
  readonly logoDataUrl: string | null
  readonly color: string | null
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
    logoDataUrl:
      row.logoMime === null || row.logoBytes === null ? null : toDataUrl({ mime: row.logoMime, bytes: row.logoBytes }),
    color: row.color,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
