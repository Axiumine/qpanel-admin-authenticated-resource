import { MAX_SECRET_PLAINTEXT_BYTES } from '@thedoctorweb_agency/qpanel-common/encryption/secretCipher'

import { AppError } from '../../errors/appError.mts'

/**
 * A password on its way to `encryptSecret`: kept exactly as typed (no trim: a password may start or end with a space) and refused
 * with `BAD_USER_INPUT` when `encryptSecret` would refuse it, so that nothing is asked of PostgreSQL for a value that cannot be
 * stored: an empty one, one over `MAX_SECRET_PLAINTEXT_BYTES` UTF-8 bytes, or one with a lone surrogate (it would come back from
 * `decryptSecret` as a different string).
 *
 * ⚠️ The value is not in any error: `AppError` carries a code and nothing else.
 */
export function readPassword(raw: string): string {
  if (raw === '' || !raw.isWellFormed() || Buffer.byteLength(raw) > MAX_SECRET_PLAINTEXT_BYTES)
    throw new AppError('BAD_USER_INPUT')

  return raw
}
