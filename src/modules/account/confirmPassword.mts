import { stampPasswordCheck } from '@axiumine/qpanel-common/session/passwordCheck'
import { assertUnderRateLimit, RATE_LIMITS } from '@axiumine/qpanel-common/session/rateLimit'

import { limitIdentity } from '../../auth/limitIdentity.mts'
import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'
import { assertCurrentPassword } from './currentPassword.mts'

/**
 * `Mutation.confirmPassword`: the admin types the password again, so that `revealSecret` works for the next ten minutes (Phase 21).
 * A reveal hands out a stored credential, and a session somebody else holds (a browser left unlocked, a stolen access token) is
 * not enough for it: the SPA asks for the password when `revealSecret` answers `PASSWORD_REQUIRED`, sends it here and asks again.
 * In this order:
 *
 * 1. the rate limit (`passwordConfirm`, per login), counted before the password is looked at, so a thief with a stolen session
 *    cannot use this as a free guessing oracle: a refused caller costs one `INCR` and no bcrypt;
 * 2. the password against the `admin` row (one bcrypt comparison). A wrong one is audited (`password_confirm_refused`, no password)
 *    and answers `INVALID_PASSWORD`, as `changePassword` does;
 * 3. the stamp: the time, in one hash of the login (`qpanel-common`'s `stampPasswordCheck`), with the window as its TTL.
 *
 * ⚠️ **A session with no login family cannot be stamped** (an access hash minted by qpanel-common 0.1.0, 90 minutes at most): it
 * answers `UNAUTHENTICATED`, which the SPA answers by refreshing, and the refresh ends it.
 */
export async function confirmPassword(_parent: unknown, args: { password: string }, context: RequestContext): Promise<boolean> {
  const { redis, keys, session, now } = context
  const familyId = session.claims['familyId']

  await assertUnderRateLimit(redis, keys, RATE_LIMITS.passwordConfirm, limitIdentity(session))

  if (familyId === undefined) throw new AppError('UNAUTHENTICATED')

  await assertCurrentPassword(context, args.password, 'password_confirm_refused')
  await stampPasswordCheck(redis, keys, familyId, now())

  return true
}
