import { checkPassword } from '@axiumine/qpanel-common/auth/credentials'
import { ADMIN_ID } from '@axiumine/qpanel-common/db/schema'
import { assertUnderRateLimit, RATE_LIMITS } from '@axiumine/qpanel-common/session/rateLimit'
import { revokeAllSessions, revokeOtherSessions } from '@axiumine/qpanel-common/session/revoke'
import { sql } from 'kysely'

import { writeAuditEvent } from '../../audit/writeAuditEvent.mts'
import { limitIdentity } from '../../auth/limitIdentity.mts'
import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'
import { readEmailClaim } from './claims.mts'
import { assertCurrentPassword, refuseCurrentPassword } from './currentPassword.mts'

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
 * 5. one transaction: the lock of the `admin` table, the row, then every session but the caller's, then the audit row. The
 *    change is only committed once the other sessions are gone, so a password that changed never leaves an old session alive. A
 *    failure of the revocation or of the audit write rolls the row back (and ends whatever sessions it had already ended, which
 *    is the safe side of the failure).
 *    ⚠️ **The lock is `ACCESS EXCLUSIVE`, which holds back even a plain `SELECT`** (ADR-031 left this open). A login stores its
 *    session and then reads the row again: either that read came before the lock, and the revocation that follows ends the
 *    session, or it waits for the commit, finds another password and ends the session itself. So no session of the old password
 *    survives, whatever happens to the revocation of step 6.
 *    ⚠️ **The row changes only while it still holds the hash step 3 checked**: of two changes that both passed the check, the one
 *    that comes second waits for the first, finds another hash and is refused (`INVALID_PASSWORD`, audited with the reason
 *    `password_changed_meanwhile`) with nothing written and no session ended. It cannot undo the first.
 *    ⚠️ **The caller's own session is looked at again as the last thing before the commit** (`UNAUTHENTICATED`, rolled back): a
 *    "sign out everywhere" or a logout pressed while the change ran ends it, and the change does not apply. A login that carries
 *    no family is ended by the revocation itself, so it is looked at before it;
 * 6. after the commit, the same revocation once more, for what was opened while step 5 ran. The change is committed, so a
 *    failure here is reported and the answer is still the change. `endedSessions` counts both rounds, the audit row the first.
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
  const { db, redis, keys, passwords, client, session, report } = context
  const email = readEmailClaim(session)

  await assertUnderRateLimit(redis, keys, RATE_LIMITS.passwordChange, limitIdentity(session))

  if (checkPassword(args.newPassword, email) !== null) throw new AppError('WEAK_PASSWORD')

  const verified = await assertCurrentPassword(context, args.currentPassword, 'password_change_refused')

  const passwordHash = await passwords.hash(args.newPassword)
  const familyId = session.claims['familyId']
  const endOtherSessions = () =>
    // Stryker disable next-line ConditionalExpression: qpanel-common's revokeOtherSessions with no family to spare is revokeAllSessions, so the branch only names the intent and no test can tell the two calls apart
    familyId === undefined ? revokeAllSessions(redis, keys, ADMIN_ID) : revokeOtherSessions(redis, keys, ADMIN_ID, familyId)

  // No hash: the session this request was authenticated with was ended (or replaced by a refresh) meanwhile. The SPA answers
  // 498 by refreshing and asking again, which a signed-out session cannot.
  const assertStillSignedIn = async (): Promise<void> => {
    if (!(await redis.hGet(session.accessKey, 'adminId'))) throw new AppError('UNAUTHENTICATED')
  }

  const endedBeforeCommit = await db.transaction().execute(async (trx) => {
    await sql`lock table qpanel.admin in access exclusive mode`.execute(trx)

    const changed = await trx
      .updateTable('admin')
      .set({ passwordHash, passwordChangedAt: sql`now()` })
      .where('id', '=', Number(ADMIN_ID))
      .where('passwordHash', '=', verified.passwordHash)
      .returning('id')
      .executeTakeFirst()

    if (changed === undefined) return undefined

    if (familyId === undefined) await assertStillSignedIn()

    const endedSessions = await endOtherSessions()

    await writeAuditEvent(trx, {
      action: 'password_changed',
      entityType: 'admin',
      entityId: ADMIN_ID,
      client,
      detail: { endedSessions }
    })

    if (familyId !== undefined) await assertStillSignedIn()

    return endedSessions
  })

  if (endedBeforeCommit === undefined) {
    return await refuseCurrentPassword(context, 'password_change_refused', 'password_changed_meanwhile')
  }

  const endedAfterCommit = await endOtherSessions().catch((error: unknown) => {
    report(error)

    return 0
  })

  return { endedSessions: endedBeforeCommit + endedAfterCommit, signedOut: familyId === undefined }
}
