import type { AuthSession } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'

/**
 * The admin's email address as the access hash carries it. The login service writes it (`claims.email`) and every refresh
 * rotation rewrites it from the `admin` row, so it is as fresh as the session and costs no database read.
 *
 * A session with no email cannot be vouched for, the way one whose TTL is gone cannot: `UNAUTHENTICATED`, which the SPA
 * answers by refreshing, and a refresh writes the claim back.
 */
export function readEmailClaim(session: AuthSession): string {
  const email = session.claims['email']

  if (email === undefined || email === '') throw new AppError('UNAUTHENTICATED')

  return email
}
