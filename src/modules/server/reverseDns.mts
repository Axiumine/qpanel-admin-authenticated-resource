import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'
import { FQDN_MAX, normalizeDomainName } from '../../input/dns.mts'
import { orInvalid, readRequiredText } from '../../input/text.mts'
import { publicHost, SERVER_ADDRESSES_MAX } from './input.mts'

// The reverse DNS names of a server's public addresses, each optional: one per address at most. The database drops a name when
// its address leaves the server's public lists (a trigger of qpanel-db-setup), so nothing here deletes one for that.

/** The reverse DNS name of one public address, as it is received and as it is answered. */
export interface ReverseDns {
  readonly address: string
  readonly name: string
}

/** The most names of one server: one for each entry of its two public lists. */
export const SERVER_REVERSE_DNS_MAX = 2 * SERVER_ADDRESSES_MAX

/**
 * The names as given: each address read as a public list reads its entry and none twice, each name a domain name, written as its
 * A-labels with no final dot. A `null` is no name.
 */
export function readReverseDns(raw: readonly ReverseDns[] | null): ReverseDns[] {
  const entries = (raw ?? []).map(({ address, name }) => ({
    address: orInvalid(publicHost(address.trim())),
    // One more than the longest name, for its final dot.
    name: orInvalid(normalizeDomainName(readRequiredText(name, FQDN_MAX + 1)))
  }))
  const addresses = new Set(entries.map((entry) => entry.address))

  if (entries.length > SERVER_REVERSE_DNS_MAX || addresses.size !== entries.length) throw new AppError('BAD_USER_INPUT')

  return entries
}

/**
 * `BAD_USER_INPUT` unless every entry names an address of one of `lists`, the public lists of the server, however each is written.
 * A list that is absent holds none.
 */
export function requireHeld(entries: readonly ReverseDns[], ...lists: (readonly string[] | undefined)[]): void {
  const addresses = new Set(lists.flatMap((list) => list?.map(publicHost)))

  if (!entries.every((entry) => addresses.has(entry.address))) throw new AppError('BAD_USER_INPUT')
}

/** Writes the names of a server. No statement for none. */
export async function insertReverseDns(db: Kysely<Database>, idServer: string, entries: readonly ReverseDns[]): Promise<void> {
  if (entries.length === 0) return

  await db
    .insertInto('serverReverseDns')
    .values(entries.map((entry) => ({ ...entry, idServer })))
    .execute()
}

/**
 * Replaces every name of a server, whose public lists are written already: `BAD_USER_INPUT` for a name of an address it does not
 * hold, which rolls the transaction back.
 */
export async function replaceReverseDns(db: Kysely<Database>, idServer: string, entries: readonly ReverseDns[]): Promise<void> {
  if (entries.length > 0) {
    const server = await db
      .selectFrom('server')
      .select(['publicIpv4', 'publicIpv6'])
      .where('id', '=', idServer)
      .executeTakeFirstOrThrow()

    requireHeld(entries, server.publicIpv4, server.publicIpv6)
  }

  await db.deleteFrom('serverReverseDns').where('idServer', '=', idServer).execute()
  await insertReverseDns(db, idServer, entries)
}

/** `Server.publicReverseDns`, in the order of the addresses: IPv4 before IPv6, each by its value. */
export async function reverseDnsOfServer(server: { id: string }, _args: unknown, { db }: RequestContext): Promise<ReverseDns[]> {
  return await db
    .selectFrom('serverReverseDns')
    .select(['address', 'name'])
    .where('idServer', '=', server.id)
    .orderBy('address')
    .execute()
}
