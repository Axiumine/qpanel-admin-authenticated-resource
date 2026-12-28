import type { DomainTable } from '@axiumine/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

import { daysUntil } from '../../input/date.mts'
import { toUnicodeName } from '../../input/dns.mts'

/** A `domain` row with the names of the registrar and the client it points at, which every read joins in: `null` with no row. */
export type DomainRow = Selectable<DomainTable> & {
  readonly registrarName: string | null
  readonly clientName: string | null
}

/** The domain as GraphQL answers it. */
export interface DomainView {
  readonly id: string
  readonly kind: DomainRow['kind']
  /** The A-label, lower case. */
  readonly name: string
  readonly unicodeName: string
  readonly idRegistrar: string | null
  readonly registrarName: string | null
  readonly idClient: string | null
  readonly clientName: string | null
  /** `YYYY-MM-DD`. */
  readonly expiresOn: string | null
  /** Whole days from today (UTC) to `expiresOn`; negative once it has passed. */
  readonly daysToExpiry: number | null
  readonly priceCents: number | null
  readonly invoiceFrequency: DomainRow['invoiceFrequency']
  readonly paymentTermsDays: number | null
  readonly autoRenew: boolean
  readonly notes: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

/** `now` is the injected clock's instant: the same one dates the whole answer. */
export function toDomain(row: DomainRow, now: number): DomainView {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    unicodeName: toUnicodeName(row.name),
    idRegistrar: row.idRegistrar,
    registrarName: row.registrarName,
    idClient: row.idClient,
    clientName: row.clientName,
    expiresOn: row.expiresOn,
    daysToExpiry: row.expiresOn === null ? null : daysUntil(row.expiresOn, now),
    priceCents: row.priceCents,
    invoiceFrequency: row.invoiceFrequency,
    paymentTermsDays: row.paymentTermsDays,
    autoRenew: row.autoRenew,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
