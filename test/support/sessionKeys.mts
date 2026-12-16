import { createSessionSigner, createSessionVerifier, sessionVerifyKeyOf } from '@axiumine/qpanel-common/session/sessionSignature'

/**
 * The keys of the tests (ADR-053). This service only **reads** sessions, so the keyspace it is given is built with `TEST_VERIFIER`; the
 * sessions a test seeds are sealed with `TEST_SIGNER`, as the login and refresh services seal the ones they write. A copy of the helper
 * of qpanel-common's `test/support/sessionKeys.mts`; the key is made up and protects nothing.
 */

/** What a service that creates or rotates a session is given as `SESSION_SIGNING_KEY`: base64 of 32 bytes. This service is given none. */
export const TEST_SIGNING_KEY = Buffer.alloc(32, 7).toString('base64')

/** What the writing half holds: it signs, and opens what it signed. Only the tests hold it. */
export const TEST_SIGNER = createSessionSigner(TEST_SIGNING_KEY)

/** What this service is given as `SESSION_VERIFY_KEY`: the public key, plain text. */
export const TEST_VERIFY_KEY = sessionVerifyKeyOf(TEST_SIGNING_KEY)

/** What the keyspace of the service reads sessions with: it opens a hash and cannot make one. */
export const TEST_VERIFIER = createSessionVerifier(TEST_VERIFY_KEY)

/** A second signer, for the tests that prove a hash signed with another key is no session. */
export const OTHER_SIGNER = createSessionSigner(Buffer.alloc(32, 9).toString('base64'))

/** The public key of `OTHER_SIGNER`: what a service given the wrong `SESSION_VERIFY_KEY` would hold. */
export const OTHER_VERIFY_KEY = sessionVerifyKeyOf(Buffer.alloc(32, 9).toString('base64'))

/** The fields of a session hash as a service wrote it: with its signature, bound to the Redis key it is stored under. */
export function sealed(redisKey: string, fields: Readonly<Record<string, string>>): Record<string, string> {
  return TEST_SIGNER.seal(redisKey, fields)
}

/** Seeds a session hash as a service wrote it. A hash put without this has no signature, which is what a forgery looks like. */
export function seedSealed(
  fake: { put(key: string, hash: Readonly<Record<string, string>>): void },
  key: string,
  fields: Readonly<Record<string, string>>
): void {
  fake.put(key, sealed(key, fields))
}

/** A stored session hash as a service reads it: opened with the tests' key, `undefined` when there is none, `{}` when it is not signed. */
export function unsealed(
  fake: { hash(key: string): Record<string, string> | undefined },
  key: string
): Record<string, string> | undefined {
  const stored = fake.hash(key)

  return stored === undefined ? undefined : TEST_SIGNER.open(key, stored)
}
