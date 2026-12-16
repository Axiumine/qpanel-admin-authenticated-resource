import type { AuthSession } from '../context.mts'

/**
 * What a per-session rate limit counts by: **the login the session descends from** (`familyId`), not the admin.
 *
 * ⚠️ **Why not the admin**: there is one admin, so a bucket keyed on the admin is one bucket for every login they have, and it is
 * counted before the password is looked at. Whoever holds one access token (a stolen one, a left-open browser) could spend the whole
 * allowance of `changePassword` or `requestEmailChange` or `revealSecret` and keep the admin's own session, on another device, from
 * using them for the hour. Keyed on the family, the same person spends only the allowance of the login they hold.
 *
 * An access hash minted before `familyId` existed (qpanel-common 0.1.0, 90 minutes at most) has none, and falls back to the admin.
 */
export function limitIdentity({ adminId, claims }: Pick<AuthSession, 'adminId' | 'claims'>): string {
  return claims['familyId'] ?? adminId
}
