import { assertUnderRateLimit, RATE_LIMITS } from '@axiumine/qpanel-common/session/rateLimit'

import { writeAuditEvent } from '../../audit/writeAuditEvent.mts'
import { limitIdentity } from '../../auth/limitIdentity.mts'
import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'
import { orNotFound, readId } from '../../input/id.mts'
import { KNOCK_SEND_LIMIT_MS, knockDurationMs, resolveKnockHost, sendKnock } from './knockSender.mts'
import { toKnockPorts } from './model.mts'

export interface KnockServerArgs {
  readonly idServer: string
  readonly sequence: 'OPEN' | 'CLOSE'
}

/**
 * `Mutation.knockServer`. It opens connections to an address the admin stored, so the caller chooses a server and one of its
 * two sequences and nothing else: the host, the ports, their order and the pause are the row's. In this order:
 *
 * 1. the rate limit, per login (`RATE_LIMITED`), counted before anything is read;
 * 2. the server's SSH endpoint (`NOT_FOUND`);
 * 3. what cannot be sent (`BAD_USER_INPUT`): a server behind a jump user, which this machine does not reach itself; an empty
 *    sequence; one whose pauses would take longer than `KNOCK_SEND_LIMIT_MS`;
 * 4. the host's address: `false` when it has none, and nothing is sent or audited;
 * 5. the audit row (`ssh_knock_sent`), before the first packet: when it cannot be written, nothing is sent;
 * 6. the knocks. `true` when they all left.
 *
 * ⚠️ No address reaches an error, a log line or Sentry: what `dns` and `net` throw stays in `knockSender.mts`.
 */
export async function knockServer(
  _parent: unknown,
  args: KnockServerArgs,
  { db, redis, keys, client, session }: RequestContext
): Promise<boolean> {
  await assertUnderRateLimit(redis, keys, RATE_LIMITS.sshKnock, limitIdentity(session))

  const idServer = readId(args.idServer)
  const endpoint = orNotFound(
    await db
      .selectFrom('sshAccess')
      .select(['host', 'knockSequence', 'knockCloseSequence', 'knockDelayMs', 'idJumpUser'])
      .where('idServer', '=', idServer)
      .executeTakeFirst()
  )
  const ports = toKnockPorts(args.sequence === 'OPEN' ? endpoint.knockSequence : endpoint.knockCloseSequence)
  const delayMs = endpoint.knockDelayMs ?? 0

  if (endpoint.idJumpUser !== null || ports.length === 0 || knockDurationMs(ports, delayMs) > KNOCK_SEND_LIMIT_MS) {
    throw new AppError('BAD_USER_INPUT')
  }

  const address = await resolveKnockHost(endpoint.host)

  if (address === undefined) return false

  await writeAuditEvent(db, {
    action: 'ssh_knock_sent',
    entityType: 'server',
    entityId: idServer,
    client,
    detail: { sequence: args.sequence.toLowerCase() }
  })

  return await sendKnock(address, ports, delayMs)
}
