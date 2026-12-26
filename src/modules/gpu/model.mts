import type { GpuTable } from '@axiumine/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

/** The GPU model as GraphQL answers it. */
export interface GpuView {
  readonly id: string
  readonly name: string
  readonly createdAt: string
  readonly updatedAt: string
}

export function toGpu(row: Selectable<GpuTable>): GpuView {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
