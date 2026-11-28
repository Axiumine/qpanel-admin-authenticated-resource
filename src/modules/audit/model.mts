import type { AuditEventTable } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

/**
 * An audit row as GraphQL answers it. `detail` is answered as stored: every writer builds it from fixed fields and none holds a
 * secret (the parent `docs/data-model.md`), and the table is append-only, so nothing here can be added to it later either.
 */
export interface AuditEventView {
  readonly id: string
  readonly occurredAt: string
  readonly action: string
  readonly entityType: string | null
  readonly entityId: string | null
  readonly ip: string | null
  readonly userAgent: string | null
  readonly detail: Readonly<Record<string, unknown>>
}

export function toAuditEvent(row: Selectable<AuditEventTable>): AuditEventView {
  return {
    id: row.id,
    occurredAt: row.occurredAt.toISOString(),
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    ip: row.ip,
    userAgent: row.userAgent,
    detail: row.detail
  }
}
