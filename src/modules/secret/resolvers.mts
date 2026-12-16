import { decryptSecret } from '@axiumine/qpanel-common/encryption/secretCipher'
import { hasRecentPasswordCheck } from '@axiumine/qpanel-common/session/passwordCheck'
import { assertUnderRateLimit, RATE_LIMITS } from '@axiumine/qpanel-common/session/rateLimit'

import { writeAuditEvent } from '../../audit/writeAuditEvent.mts'
import { limitIdentity } from '../../auth/limitIdentity.mts'
import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'
import { orNotFound, readId } from '../../input/id.mts'

/**
 * `Mutation.revealSecret`: the one operation that answers a plaintext, and the one call of `decryptSecret` of this service (semgrep
 * `qpanel-decrypt-only-in-secret-module`). In this order, and nothing is returned until the last step has succeeded:
 *
 * 1. the rate limit, per login (`limitIdentity`), counted before anything is read (`RATE_LIMITED`, 30 a minute: qpanel-common's `RATE_LIMITS.revealSecret`);
 * 2. the password: it must have been typed within the last ten minutes (a login counts, and so does `confirmPassword`), or the answer is
 *    `PASSWORD_REQUIRED` and nothing is read, decrypted or audited. A session with no login family cannot have typed it: the same
 *    answer, and the SPA's `confirmPassword` then answers `UNAUTHENTICATED`;
 * 3. the row: `NOT_FOUND` for an id that is no UUID and for one that names no row. Its canonical id (the database's, lower case) is
 *    what the ciphertext is bound to;
 * 4. the decryption, with the ring's key of the version the row names (every version the ring holds works). `decryptSecret` refuses
 *    a purpose that is not one of `SECRET_PURPOSES`, and fails with one error and one message for every other cause (a wrong key,
 *    a flipped byte, a ciphertext of another row): the error model answers a generic 500 and reports the error's name, never a message;
 * 5. the `secret_revealed` audit row (the secret's id, an empty `detail`, the caller's address and `User-Agent`). **Fail closed**: if
 *    the insert fails, the plaintext is dropped with the error and the caller gets a 500.
 *
 * ⚠️ The plaintext is a local that goes from `decryptSecret` to the return: never logged, never in an error, never in the audit row.
 * It is a mutation, so no cache keeps it.
 */
export async function revealSecret(_parent: unknown, args: { id: string }, context: RequestContext): Promise<string> {
  const { db, redis, keys, masterKeyRing, session, client, now } = context
  const familyId = session.claims['familyId']

  await assertUnderRateLimit(redis, keys, RATE_LIMITS.revealSecret, limitIdentity(session))

  if (familyId === undefined || !(await hasRecentPasswordCheck(redis, keys, familyId, now()))) {
    throw new AppError('PASSWORD_REQUIRED')
  }

  const row = orNotFound(await db.selectFrom('secret').selectAll().where('id', '=', readId(args.id)).executeTakeFirst())
  const plaintext = decryptSecret(masterKeyRing, { id: row.id, purpose: row.purpose }, row)

  await writeAuditEvent(db, { action: 'secret_revealed', entityType: 'secret', entityId: row.id, client, detail: {} })

  return plaintext
}

export const resolvers = {
  Mutation: { revealSecret }
}
