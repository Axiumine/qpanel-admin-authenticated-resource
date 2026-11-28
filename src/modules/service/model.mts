import type { ServiceTable } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

/** The service as GraphQL answers it. The three billing fields are all `null` or all set. */
export interface ServiceView {
  readonly id: string
  readonly idSubdomain: string
  readonly name: string
  readonly port: number | null
  readonly priceCents: number | null
  readonly invoiceFrequency: Selectable<ServiceTable>['invoiceFrequency']
  readonly paymentTermsDays: number | null
  readonly notes: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export function toService(row: Selectable<ServiceTable>): ServiceView {
  return {
    id: row.id,
    idSubdomain: row.idSubdomain,
    name: row.name,
    port: row.port,
    priceCents: row.priceCents,
    invoiceFrequency: row.invoiceFrequency,
    paymentTermsDays: row.paymentTermsDays,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
