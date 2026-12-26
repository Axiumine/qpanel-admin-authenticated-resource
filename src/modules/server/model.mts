import type { Currency, ServerTable } from '@axiumine/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

/** The server as GraphQL answers it, with the name of its datacenter joined in. */
export interface ServerView {
  readonly id: string
  readonly idDatacenter: string
  readonly datacenterName: string
  readonly name: string
  readonly notes: string | null
  readonly publicIpv4: string[]
  readonly publicIpv6: string[]
  readonly privateIpv4: string[]
  readonly privateIpv6: string[]
  readonly floatingIps: string[]
  readonly cpuCount: number | null
  readonly ramGb: number | null
  readonly monthlyPriceCents: number | null
  readonly monthlyPriceCurrency: Currency
  readonly renewalMonths: number | null
  /** `YYYY-MM-DD`: `renewalMonths` count from it. */
  readonly renewalDate: string | null
  /** For `Server.isoImage`; no field of the SDL. */
  readonly idIsoImage: string | null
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
    publicIpv4: row.publicIpv4,
    publicIpv6: row.publicIpv6,
    privateIpv4: row.privateIpv4,
    privateIpv6: row.privateIpv6,
    floatingIps: row.floatingIps,
    cpuCount: row.cpuCount,
    ramGb: row.ramGb,
    monthlyPriceCents: row.monthlyPriceCents,
    monthlyPriceCurrency: row.monthlyPriceCurrency,
    renewalMonths: row.renewalMonths,
    renewalDate: row.renewalDate,
    idIsoImage: row.idIsoImage,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
