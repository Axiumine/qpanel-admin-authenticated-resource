import { ADMIN_ID } from '@thedoctorweb_agency/qpanel-common/db/schema'

import { writeAuditEvent } from '../../audit/writeAuditEvent.mts'
import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'

/**
 * Checks the password the caller says is the admin's, against the `admin` row: one bcrypt comparison, and nothing else of the row is
 * read. A wrong one is audited as `refusal` (`password_change_refused` or `email_change_refused`, with the reason and no password) and
 * answers `INVALID_PASSWORD`, the one code both mutations share.
 *
 * A valid session with no admin row cannot be vouched for: `UNAUTHENTICATED`, which the SPA answers by refreshing, and the refresh
 * ends the session.
 */
export async function assertCurrentPassword(
  context: Pick<RequestContext, 'db' | 'passwords' | 'client'>,
  currentPassword: string,
  refusal: 'password_change_refused' | 'email_change_refused'
): Promise<void> {
  const { db, passwords, client } = context
  const admin = await db.selectFrom('admin').select('passwordHash').where('id', '=', Number(ADMIN_ID)).executeTakeFirst()

  if (admin === undefined) throw new AppError('UNAUTHENTICATED')

  if (await passwords.verify(currentPassword, admin.passwordHash)) return

  await writeAuditEvent(db, {
    action: refusal,
    entityType: 'admin',
    entityId: ADMIN_ID,
    client,
    detail: { reason: 'wrong_password' }
  })

  throw new AppError('INVALID_PASSWORD')
}
