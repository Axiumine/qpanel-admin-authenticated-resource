import type { DatacenterTable } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

/** The datacenter as GraphQL answers it. */
export interface DatacenterView {
  readonly id: string
  readonly name: string
  readonly provider: string | null
  readonly region: string | null
  readonly notes: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export function toDatacenter(row: Selectable<DatacenterTable>): DatacenterView {
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    region: row.region,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
