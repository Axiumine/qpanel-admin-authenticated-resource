import {
  type AuditEvent as LibraryAuditEvent,
  writeAuditEvent as appendAuditEvent
} from '@axiumine/qpanel-common/audit/writeAuditEvent'
import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'

/**
 * What this service writes to `audit_event.action` (free text in the database; the parent `docs/data-model.md` lists every action).
 * `password_changed`: the admin changed the password (`detail` holds how many other sessions ended). `password_change_refused`: the
 * current password was wrong. `email_change_requested`: the confirmation link went out. `email_change_refused`: the current password
 * was wrong. `password_confirm_refused`: the password typed again for a reveal was wrong. `secret_revealed`: `revealSecret` answered the
 * plaintext of one secret (`detail` is empty: never the value). `ssh_knock_sent`: `knockServer` sent a server's knock sequence
 * (`detail` holds which one, `open` or `close`: never the host or a port).
 */
export type AuditAction =
  | 'password_changed'
  | 'password_change_refused'
  | 'password_confirm_refused'
  | 'email_change_requested'
  | 'email_change_refused'
  | 'secret_revealed'
  | 'ssh_knock_sent'

/** A row of this service: what it is about is the admin, the secret that was revealed or the server that was knocked. */
export type AuditEvent = LibraryAuditEvent<AuditAction> & {
  readonly entityType: 'admin' | 'secret' | 'server'
  readonly entityId: string
}

/**
 * Appends one row to `audit_event` with qpanel-common's writer, for this service's actions only. Inside a transaction the row
 * commits or rolls back with the change it describes.
 */
export function writeAuditEvent(db: Kysely<Database>, event: AuditEvent): Promise<void> {
  return appendAuditEvent<AuditAction>(db, event)
}
