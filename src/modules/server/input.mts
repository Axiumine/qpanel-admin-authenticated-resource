import { isIPv4, isIPv6 } from 'node:net'

import { readCalendarDate } from '../../input/date.mts'
import { normalizeAddress } from '../../input/dns.mts'
import { ifGiven, orInvalid, readNotes, readRequiredText } from '../../input/text.mts'
import { type HardwareFieldsInput, type HardwareValues, readHardware } from './hardware.mts'
import type { ReverseDns } from './reverseDns.mts'

/** The longest server name. The column is unbounded; this is the limit of this service, and the SPA's. */
export const SERVER_NAME_MAX = 100

/** The most addresses in one list of a server, as its column holds them. */
export const SERVER_ADDRESSES_MAX = 32

/** A prefix length of an IPv6 address: 1 to 128. */
const PREFIX_LENGTH = /^(?:[1-9]\d?|1[01]\d|12[0-8])$/

/** Reads one entry of a list whose addresses `isFamily` takes: the address in canonical form, or `null` for anything else. */
const hostOf = (isFamily: (address: string) => boolean) => (text: string) => {
  const address = normalizeAddress(text)

  // Text that is no address is `null` here, and `isFamily` takes neither family for the word `null`.
  return isFamily(String(address)) ? address : null
}

const ipv4Host = hostOf(isIPv4)
const ipv6Host = hostOf(isIPv6)

/**
 * An IPv6 address, alone or with a prefix length (`2001:db8::/64`), written back as `inet` writes it: a /128 is the address
 * alone.
 */
function ipv6WithPrefix(text: string): string | null {
  const slash = text.indexOf('/')

  if (slash === -1) return ipv6Host(text)

  const address = ipv6Host(text.slice(0, slash))
  const length = text.slice(slash + 1)

  if (address === null || !PREFIX_LENGTH.test(length)) return null

  return length === '128' ? address : `${address}/${length}`
}

/** An address as the public lists of a server hold it: an IPv4 one, or an IPv6 one with or without a prefix length. */
export const publicHost = (text: string): string | null => ipv4Host(text) ?? ipv6WithPrefix(text)

/**
 * The address lists of a server, each with how it reads an entry: one family, or either for the floating ones. `localhost` is
 * neither. Only a public IPv6 takes a prefix length: a hosting provider gives a server a whole network.
 */
const ADDRESS_LISTS = [
  ['publicIpv4', ipv4Host],
  ['publicIpv6', ipv6WithPrefix],
  ['privateIpv4', ipv4Host],
  ['privateIpv6', ipv6Host],
  ['floatingIps', (text: string) => ipv4Host(text) ?? ipv6Host(text)]
] as const

type AddressList = (typeof ADDRESS_LISTS)[number][0]

/** The fields of a server as an operation receives them: every one may be absent. `name` takes no `null`; the others do (which clears them). */
export interface ServerFieldsInput
  extends Readonly<Partial<Record<AddressList, readonly string[] | null>>>, HardwareFieldsInput {
  readonly name?: string | null
  readonly notes?: string | null
  /** Rows of their own (`readReverseDns`), like the disks. */
  readonly publicReverseDns?: readonly ReverseDns[] | null
  /** The day `created_at` falls on, which the database works out (`onDay`): no column of its own. */
  readonly createdOn?: string | null
}

/** What `createServer` receives: the schema makes `idDatacenter` and `name` required. */
export type ServerCreateInput = ServerFieldsInput & { readonly idDatacenter: string; readonly name: string }

/** What `updateServer` receives: every field may be absent. A server does not move to another datacenter. */
export type ServerUpdateInput = ServerFieldsInput

/** The columns an operation writes, validated. A column that is absent here is not written. */
export interface ServerValues extends Partial<Record<AddressList, string[]>>, HardwareValues {
  name?: string
  notes?: string | null
}

/** The name, trimmed, 1 to 100 characters. A `null` (an update that names the field and gives no value) is as blank as `''`. */
export function readServerName(raw: string | null): string {
  return readRequiredText(raw ?? '', SERVER_NAME_MAX)
}

/** The day a server was created, a calendar date that exists; `undefined` when none is given. */
export function readCreatedOn(raw: string | null | undefined): string | undefined {
  return ifGiven(raw, (text) => orInvalid(readCalendarDate(text)))
}

/**
 * One address list: each entry trimmed and read by `read`, none twice, `SERVER_ADDRESSES_MAX` at most. A `null` is the empty
 * list.
 */
function readAddresses(raw: readonly string[] | null, read: (text: string) => string | null): string[] {
  const addresses = (raw ?? []).map((text) => orInvalid(read(text.trim())))

  return orInvalid(addresses.length <= SERVER_ADDRESSES_MAX && new Set(addresses).size === addresses.length ? addresses : null)
}

/** The columns `updateServer` sets: only what the input names. */
export function readServerUpdate(input: ServerUpdateInput): ServerValues {
  const values: ServerValues = readHardware(input)

  if (input.name !== undefined) values.name = readServerName(input.name)
  if (input.notes !== undefined) values.notes = readNotes(input.notes)

  for (const [list, read] of ADDRESS_LISTS) {
    const given = input[list]

    if (given !== undefined) values[list] = readAddresses(given, read)
  }

  return values
}

/** The row `createServer` inserts (without its datacenter). */
export function readServerCreate(input: ServerFieldsInput & { readonly name: string }): ServerValues & { name: string } {
  return { ...readServerUpdate(input), name: readServerName(input.name) }
}
