import { ADMIN_ID } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Keyspace } from '@thedoctorweb_agency/qpanel-common/session/keyspace'
import { readAccessSession, type SessionStore } from '@thedoctorweb_agency/qpanel-common/session/sessionData'

import type { AuthSession } from '../context.mts'
import { AppError } from '../errors/appError.mts'
import { parseBearer } from './bearer.mts'

/**
 * The admin session behind an `Authorization` header, or an `AppError`:
 *
 * - `UNAUTHENTICATED` when the header is absent or malformed, or when no live access session backs the token (expired,
 *   revoked, never issued). The SPA answers it by refreshing and retrying once.
 * - `FORBIDDEN` when a session exists but is not the admin's. There is one tier, so this is defence in depth.
 *
 * The expiry is Redis's: the access hash is written with a TTL (never sliding), so a token past its time is a miss here.
 * ⚠️ The key comes from qpanel-common's keyspace, built from the digest of the prefixed token. Never from the raw token.
 */
export async function authenticate(
  store: Pick<SessionStore, 'hGetAll'>,
  keys: Keyspace,
  authorization: string
): Promise<AuthSession> {
  const token = parseBearer(authorization)

  if (token === undefined) throw new AppError('UNAUTHENTICATED')

  const session = await readAccessSession(store, keys, token)

  if (session === undefined) throw new AppError('UNAUTHENTICATED')
  if (session.adminId !== ADMIN_ID) throw new AppError('FORBIDDEN')

  const { adminId, ...claims } = session

  return { adminId, claims, accessKey: keys.session(token) }
}
