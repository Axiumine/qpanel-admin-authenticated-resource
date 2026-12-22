import type { ServiceTable } from '@axiumine/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

import type { ServerView } from '../server/model.mts'
import type { ServiceCredentialView } from '../serviceCredential/model.mts'

/** The service as GraphQL answers it, with the server it names. The three billing fields are all `null` or all set. */
export interface ServiceView {
  readonly id: string
  readonly idSubdomain: string
  readonly name: string
  readonly port: number | null
  readonly idServer: string | null
  readonly server: ServerView | null
  readonly host: string | null
  readonly url: string | null
  readonly version: string | null
  readonly repositoryUrl: string | null
  readonly priceCents: number | null
  readonly invoiceFrequency: Selectable<ServiceTable>['invoiceFrequency']
  readonly paymentTermsDays: number | null
  readonly notes: string | null
  readonly createdAt: string
  readonly updatedAt: string
  /** There when the service was read as part of a tree; absent otherwise, when `Service.credentials` reads its own. */
  readonly credentials?: readonly ServiceCredentialView[]
}

/** `servers` holds the server the row names, by id (`serversById`). */
export function toService(row: Selectable<ServiceTable>, servers: ReadonlyMap<string | null, ServerView>): ServiceView {
  return {
    id: row.id,
    idSubdomain: row.idSubdomain,
    name: row.name,
    port: row.port,
    idServer: row.idServer,
    server: servers.get(row.idServer) ?? null,
    host: row.host,
    url: row.url,
    version: row.version,
    repositoryUrl: row.repositoryUrl,
    priceCents: row.priceCents,
    invoiceFrequency: row.invoiceFrequency,
    paymentTermsDays: row.paymentTermsDays,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
