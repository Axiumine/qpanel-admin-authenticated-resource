import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'

import type { ClientInfo } from '../http/client.mts'

// TODO(common): a copy of qpanel-public-authorization's `src/lib/audit/writeAuditEvent.mts` with this service's actions.

/**
 * What this service writes to `audit_event.action` (free text in the database; the parent `docs/data-model.md` lists every action).
 * `password_changed`: the admin changed the password (`detail` holds how many other sessions ended). `password_change_refused`: the
 * current password was wrong. `email_change_requested`: the confirmation link went out. `email_change_refused`: the current password
 * was wrong. `password_confirm_refused`: the password typed again for a reveal was wrong. `secret_revealed`: `revealSecret` answered the
 * plaintext of one secret (`detail` is empty: never the value).
 */
export type AuditAction =
  | 'password_changed'
  | 'password_change_refused'
  | 'password_confirm_refused'
  | 'email_change_requested'
  | 'email_change_refused'
  | 'secret_revealed'

export interface AuditEvent {
  readonly action: AuditAction
  /** What the row is about: the admin, or the secret that was revealed (`entityId` is the secret's id). */
  readonly entityType: 'admin' | 'secret'
  readonly entityId: string
  readonly client: ClientInfo
  /** ⚠️ Never a password, a token or a hash: the table is append-only, so whatever goes in stays for good. */
  readonly detail: Readonly<Record<string, string | number | boolean>>
}

/**
 * Appends one row to `audit_event`. Takes a `Kysely` so it can run inside a transaction (`Transaction` extends it): the row
 * then commits or rolls back with the change it describes. The app role can insert and read this table, never update or delete.
 */
export async function writeAuditEvent(db: Kysely<Database>, event: AuditEvent): Promise<void> {
  await db
    .insertInto('auditEvent')
    .values({
      action: event.action,
      entityType: event.entityType,
      entityId: event.entityId,
      ip: event.client.ip,
      userAgent: event.client.userAgent,
      detail: JSON.stringify(event.detail)
    })
    .execute()
}
