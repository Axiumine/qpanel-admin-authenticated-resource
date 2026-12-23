import { isIP, isIPv4, isIPv6 } from 'node:net'

import { normalizeAddress } from '../../input/dns.mts'
import { orInvalid, readNotes, readRequiredText } from '../../input/text.mts'
import { type HardwareFieldsInput, type HardwareValues, readHardware } from './hardware.mts'

/** The longest server name. The column is unbounded; this is the limit of this service, and the SPA's. */
export const SERVER_NAME_MAX = 100

/** The most addresses in one list of a server, as its column holds them. */
export const SERVER_ADDRESSES_MAX = 32

/** The address lists of a server, each with what it takes: one family, or either for the floating ones. `localhost` is neither. */
const ADDRESS_LISTS = [
  ['publicIpv4', isIPv4],
  ['publicIpv6', isIPv6],
  ['privateIpv4', isIPv4],
  ['privateIpv6', isIPv6],
  ['floatingIps', (address: string) => isIP(address) !== 0]
] as const

type AddressList = (typeof ADDRESS_LISTS)[number][0]

/** The fields of a server as an operation receives them: every one may be absent. `name` takes no `null`; the others do (which clears them). */
export interface ServerFieldsInput
  extends Readonly<Partial<Record<AddressList, readonly string[] | null>>>, HardwareFieldsInput {
  readonly name?: string | null
  readonly notes?: string | null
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

/**
 * One address list: each entry trimmed, an address `isFamily` takes, in canonical form, none twice, `SERVER_ADDRESSES_MAX`
 * at most. A `null` is the empty list.
 */
function readAddresses(raw: readonly string[] | null, isFamily: (address: string) => boolean): string[] {
  const addresses = (raw ?? []).map((text) => {
    const address = orInvalid(normalizeAddress(text.trim()))

    return orInvalid(isFamily(address) ? address : null)
  })

  return orInvalid(addresses.length <= SERVER_ADDRESSES_MAX && new Set(addresses).size === addresses.length ? addresses : null)
}

/** The columns `updateServer` sets: only what the input names. */
export function readServerUpdate(input: ServerUpdateInput): ServerValues {
  const values: ServerValues = readHardware(input)

  if (input.name !== undefined) values.name = readServerName(input.name)
  if (input.notes !== undefined) values.notes = readNotes(input.notes)

  for (const [list, isFamily] of ADDRESS_LISTS) {
    const given = input[list]

    if (given !== undefined) values[list] = readAddresses(given, isFamily)
  }

  return values
}

/** The row `createServer` inserts (without its datacenter). */
export function readServerCreate(input: ServerFieldsInput & { readonly name: string }): ServerValues & { name: string } {
  return { ...readServerUpdate(input), name: readServerName(input.name) }
}
