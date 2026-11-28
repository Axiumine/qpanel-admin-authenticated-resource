import type { RateLimitPolicy } from '@thedoctorweb_agency/qpanel-common/session/rateLimit'

/**
 * Limits of this service that `RATE_LIMITS` of qpanel-common does not carry yet.
 *
 * - `passwordChange`: `changePassword` attempts per admin per hour, counted before the password is looked at, so a refused caller
 *   costs one Redis `INCR` and no bcrypt. A session that stole the admin's access token gets ten guesses at the current password an
 *   hour, not the fifty of a login.
 */
// TODO(common): move to RATE_LIMITS in qpanel-common 0.3.0, next to `emailChange`.
export const LOCAL_RATE_LIMITS = {
  passwordChange: { bucket: 'password-change', limit: 10, windowSeconds: 3600 }
} as const satisfies Record<string, RateLimitPolicy>
