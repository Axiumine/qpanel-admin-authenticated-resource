import { normalizeEmail } from '@axiumine/qpanel-common/auth/credentials'
import { deleteEmailChangeToken, issueEmailChangeToken } from '@axiumine/qpanel-common/db/emailChange'
import { ADMIN_ID } from '@axiumine/qpanel-common/db/schema'
import { assertUnderRateLimit, RATE_LIMITS } from '@axiumine/qpanel-common/session/rateLimit'

import { writeAuditEvent } from '../../audit/writeAuditEvent.mts'
import { limitIdentity } from '../../auth/limitIdentity.mts'
import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'
import { readEmailClaim } from './claims.mts'
import { assertCurrentPassword } from './currentPassword.mts'

export interface RequestEmailChangeArgs {
  readonly newEmail: string
  readonly currentPassword: string
}

/**
 * `Mutation.requestEmailChange` (ADR-009), in this order, cheapest and least revealing first:
 *
 * 1. the session must carry an email claim (`UNAUTHENTICATED` otherwise), then the rate limit, per admin (`RATE_LIMITS.emailChange`:
 *    each request sends two mails);
 * 2. the new address, in the normal form of the `admin` table: anything else, and the address the admin already has, is
 *    `BAD_USER_INPUT`;
 * 3. the current password against the `admin` row (`INVALID_PASSWORD`, audited as `email_change_refused`);
 * 4. mail must be set up (`MAIL_UNAVAILABLE`), and this is after the password check, so a stranger learns nothing about the server;
 * 5. the `email_change_requested` audit row, with the new address, **before** anything leaves the server: a request that cannot be
 *    written down sends no mail and stores no token;
 * 6. the pending change, a row of `email_change` in PostgreSQL (never Redis, where whoever can write could invent one): the token's
 *    digest for 24 hours with the new address and with the address, the password time and the last write of the `admin` row step 3
 *    read, so that a password change or another email change made meanwhile ends it. It replaces any older pending change, whose
 *    link stops working. Then the notice to the **old** address (the row's), with no link, and only then the link to the **new**
 *    one. If either mail is refused the pending change is deleted and the answer is `MAIL_FAILED`: a link nobody received must not
 *    stay valid. (The audit row stays: the request was made.)
 *
 * ⚠️ **The token is a credential**: it goes into the link and nowhere else. Not into the audit row, not into a log, not into an error,
 * not into the answer. The address changes only when the link is opened (`confirmEmailChange`, in qpanel-public-authorization).
 */
export async function requestEmailChange(
  _parent: unknown,
  args: RequestEmailChangeArgs,
  context: RequestContext
): Promise<boolean> {
  const { db, redis, keys, client, mail, session } = context
  const email = readEmailClaim(session)

  await assertUnderRateLimit(redis, keys, RATE_LIMITS.emailChange, limitIdentity(session))

  const newEmail = normalizeEmail(args.newEmail)

  if (newEmail === null || newEmail === email) throw new AppError('BAD_USER_INPUT')

  const admin = await assertCurrentPassword(context, args.currentPassword, 'email_change_refused')

  if (mail === undefined) throw new AppError('MAIL_UNAVAILABLE')

  await writeAuditEvent(db, {
    action: 'email_change_requested',
    entityType: 'admin',
    entityId: ADMIN_ID,
    client,
    detail: { newEmail }
  })

  const token = await issueEmailChangeToken(db, {
    newEmail,
    oldEmail: admin.email,
    passwordChangedAt: admin.passwordChangedAt,
    adminUpdatedAt: admin.updatedAt
  })

  if (!((await mail.sendEmailChangeNotice(admin.email, newEmail)) && (await mail.sendEmailChangeLink(newEmail, token)))) {
    await deleteEmailChangeToken(db, token)

    throw new AppError('MAIL_FAILED')
  }

  return true
}
