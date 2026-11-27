import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'

/**
 * `Query.session`: the lifetime left on the access token. The access hash is written with a TTL and never slides, so the
 * TTL is the expiry. A token that is gone between authentication and this read (`-2`) or has no TTL (`-1`, which nothing
 * qpanel-common writes) is treated as gone: the session cannot be vouched for.
 */
export async function readSession(_parent: unknown, _args: unknown, context: RequestContext): Promise<{ expiresAt: string }> {
  const ttlSeconds = await context.redis.ttl(context.session.accessKey)

  if (ttlSeconds < 0) throw new AppError('UNAUTHENTICATED')

  return { expiresAt: new Date(context.now() + ttlSeconds * 1000).toISOString() }
}

export const resolvers = {
  Query: { session: readSession }
}
