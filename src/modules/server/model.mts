import type { ServerTable } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

/** The server as GraphQL answers it, with the name of its datacenter joined in. */
export interface ServerView {
  readonly id: string
  readonly idDatacenter: string
  readonly datacenterName: string
  readonly name: string
  readonly notes: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export type ServerRow = Selectable<ServerTable> & { readonly datacenterName: string }

export function toServer(row: ServerRow): ServerView {
  return {
    id: row.id,
    idDatacenter: row.idDatacenter,
    datacenterName: row.datacenterName,
    name: row.name,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
