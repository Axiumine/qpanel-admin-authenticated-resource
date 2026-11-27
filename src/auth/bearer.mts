import { ACCESS_TOKEN_PREFIX } from '@thedoctorweb_agency/qpanel-common/session/lifecycle'

/** `Bearer ` then `access:` then a lowercase UUID, and nothing more. The login service mints exactly this shape. */
const BEARER = new RegExp(`^Bearer (${ACCESS_TOKEN_PREFIX}[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$`)

/**
 * The prefixed access token (`access:<uuid>`) of an `Authorization` header, or `undefined` when the header is absent or
 * is anything but `Bearer access:<uuid>`. The prefixed form is what qpanel-common's keyspace takes.
 *
 * Strict on purpose: a refresh token (`refresh:...`), a token with a stray space, an upper-case `BEARER` or a UUID with
 * the wrong shape is not a credential this service accepts, and none of them is looked up in Redis.
 */
export function parseBearer(header: string): string | undefined {
  return BEARER.exec(header)?.[1]
}
