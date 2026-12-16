import { ADMIN_ID } from '@axiumine/qpanel-common/db/schema'

import { writeAuditEvent } from '../../audit/writeAuditEvent.mts'
import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'

/** The `admin` row the current password was checked against: what a change that follows is bound to. */
export interface VerifiedAdmin {
  readonly email: string
  readonly passwordHash: string
  readonly passwordChangedAt: Date
  /** When the row was last written: a pending email change records it, so that an address that goes away and comes back ends the link (S-17). */
  readonly updatedAt: Date
}

type Refusal = 'password_change_refused' | 'password_confirm_refused' | 'email_change_refused'

/**
 * Refuses a current password: audits it as `refusal`, with the reason and no password, and answers `INVALID_PASSWORD`, the one
 * code both mutations share. `password_changed_meanwhile` is a password that was right when it was checked and is not any more.
 */
export async function refuseCurrentPassword(
  context: Pick<RequestContext, 'db' | 'client'>,
  refusal: Refusal,
  reason: 'wrong_password' | 'password_changed_meanwhile'
): Promise<never> {
  const { db, client } = context

  await writeAuditEvent(db, { action: refusal, entityType: 'admin', entityId: ADMIN_ID, client, detail: { reason } })

  throw new AppError('INVALID_PASSWORD')
}

/**
 * Checks the password the caller says is the admin's, against the `admin` row: one bcrypt comparison, and of the row only the hash,
 * the address and the time of the last password change are read; it answers them. A wrong password is refused
 * (`refuseCurrentPassword`).
 *
 * ⚠️ **The check holds only for the row as it was read**: bcrypt takes a quarter of a second, and the password may change
 * meanwhile. Whatever acts on it binds its write to what is answered here.
 *
 * A valid session with no admin row cannot be vouched for: `UNAUTHENTICATED`, which the SPA answers by refreshing, and the refresh
 * ends the session.
 */
export async function assertCurrentPassword(
  context: Pick<RequestContext, 'db' | 'passwords' | 'client'>,
  currentPassword: string,
  refusal: Refusal
): Promise<VerifiedAdmin> {
  const { db, passwords } = context
  const admin = await db
    .selectFrom('admin')
    .select(['passwordHash', 'email', 'passwordChangedAt', 'updatedAt'])
    .where('id', '=', Number(ADMIN_ID))
    .executeTakeFirst()

  if (admin === undefined) throw new AppError('UNAUTHENTICATED')

  if (await passwords.verify(currentPassword, admin.passwordHash)) return admin

  return await refuseCurrentPassword(context, refusal, 'wrong_password')
}
