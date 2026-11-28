import { ADMIN_ID } from '@thedoctorweb_agency/qpanel-common/db/schema'
import { assertUnderRateLimit } from '@thedoctorweb_agency/qpanel-common/session/rateLimit'
import { revokeAllSessions, revokeOtherSessions } from '@thedoctorweb_agency/qpanel-common/session/revoke'
import { sql } from 'kysely'

import { writeAuditEvent } from '../../audit/writeAuditEvent.mts'
import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'
import { readEmailClaim } from './claims.mts'
import { checkPassword } from './credentials.mts'
import { LOCAL_RATE_LIMITS } from './rateLimits.mts'

export interface ChangePasswordArgs {
  readonly currentPassword: string
  readonly newPassword: string
}

export interface PasswordChange {
  /** How many other sessions the change ended. */
  readonly endedSessions: number
  /** `true` when the caller's own session ended too: an access hash minted before `familyId` existed cannot name what to keep. */
  readonly signedOut: boolean
}

/**
 * `Mutation.changePassword`, in this order, cheapest and least revealing first:
 *
 * 1. the rate limit, per admin, counted before the password is looked at (a refused caller costs one `INCR` and no bcrypt);
 * 2. the policy on the new password, against the session's email (`WEAK_PASSWORD`: the SPA checks the same policy and says its
 *    own words, the service answers with the code and nothing else);
 * 3. the current password against the `admin` row, one bcrypt comparison. A wrong one is audited (`password_change_refused`) and
 *    answers `INVALID_PASSWORD`;
 * 4. one bcrypt hash at 14 rounds, outside any transaction;
 * 5. one transaction: the row, then every session but the caller's, then the audit row. The change is only committed once the
 *    other sessions are gone, so a password that changed never leaves an old session alive. A failure of the revocation or of the
 *    audit write rolls the row back (and ends whatever sessions it had already ended, which is the safe side of the failure).
 *
 * The caller stays signed in on this device: `revokeOtherSessions` spares the login family its access hash names. An access hash
 * minted before `familyId` existed (qpanel-common 0.1.0, 90 minutes at most) cannot name one, so every session ends, the caller's
 * included, and the answer says so (`signedOut`).
 */
export async function changePassword(
  _parent: unknown,
  args: ChangePasswordArgs,
  context: RequestContext
): Promise<PasswordChange> {
  const { db, redis, keys, passwords, client, session } = context
  const email = readEmailClaim(session)

  await assertUnderRateLimit(redis, keys, LOCAL_RATE_LIMITS.passwordChange, ADMIN_ID)

  if (checkPassword(args.newPassword, email) !== null) throw new AppError('WEAK_PASSWORD')

  const admin = await db.selectFrom('admin').select('passwordHash').where('id', '=', Number(ADMIN_ID)).executeTakeFirst()

  // The session is valid and there is no admin row: it cannot be vouched for. The SPA refreshes, and the refresh ends the session.
  if (admin === undefined) throw new AppError('UNAUTHENTICATED')

  if (!(await passwords.verify(args.currentPassword, admin.passwordHash))) {
    await writeAuditEvent(db, {
      action: 'password_change_refused',
      entityType: 'admin',
      entityId: ADMIN_ID,
      client,
      detail: { reason: 'wrong_password' }
    })

    throw new AppError('INVALID_PASSWORD')
  }

  const passwordHash = await passwords.hash(args.newPassword)
  const familyId = session.claims['familyId']

  return await db.transaction().execute(async (trx) => {
    await trx
      .updateTable('admin')
      .set({ passwordHash, passwordChangedAt: sql`now()` })
      .where('id', '=', Number(ADMIN_ID))
      .returning('id')
      .executeTakeFirstOrThrow()

    const endedSessions =
      familyId === undefined
        ? await revokeAllSessions(redis, keys, ADMIN_ID)
        : await revokeOtherSessions(redis, keys, ADMIN_ID, familyId)

    await writeAuditEvent(trx, {
      action: 'password_changed',
      entityType: 'admin',
      entityId: ADMIN_ID,
      client,
      detail: { endedSessions }
    })

    return { endedSessions, signedOut: familyId === undefined }
  })
}
