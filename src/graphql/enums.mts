import { KNOCK_PROTOCOLS, SSH_AUTH_METHODS } from '@axiumine/qpanel-common/catalogues/ssh'
import {
  CPU_KINDS,
  CURRENCIES,
  DB_ENGINES,
  DB_TOPOLOGIES,
  DISK_TECHNOLOGIES,
  DOMAIN_KINDS,
  ENVIRONMENTS,
  INVOICE_FREQUENCIES,
  RAID_KINDS,
  RAID_LEVELS,
  SERVICE_CREDENTIAL_KINDS,
  SSH_KEY_KINDS
} from '@axiumine/qpanel-common/db/schema'
import { SECRET_PURPOSES } from '@axiumine/qpanel-common/encryption/secretCipher'

/**
 * A GraphQL enum maps its upper-case names to the values the database stores: `{ ONE_OFF: 'one_off' }`. Resolvers answer and
 * receive the stored value (`'one_off'`), and GraphQL shows the name. Built from qpanel-common's lists of the database enums, of
 * the secret purposes and of the SSH rules, so a value one of them gains must be added to the SDL in `base.mts` too (the schema
 * refuses a mapping the SDL lacks, and a test compares both). A dot or a hyphen, which a GraphQL name cannot hold, is an
 * underscore in the name.
 */
function enumValues<Value extends string>(values: readonly Value[]): Record<string, Value> {
  return Object.fromEntries(values.map((value) => [value.replace(/[.-]/gu, '_').toUpperCase(), value]))
}

/** The resolver map of the enums of `base.mts`. */
export const ENUM_RESOLVERS = {
  Environment: enumValues(ENVIRONMENTS),
  CpuKind: enumValues(CPU_KINDS),
  Currency: enumValues(CURRENCIES),
  DbEngine: enumValues(DB_ENGINES),
  DbTopology: enumValues(DB_TOPOLOGIES),
  DiskTechnology: enumValues(DISK_TECHNOLOGIES),
  DomainKind: enumValues(DOMAIN_KINDS),
  InvoiceFrequency: enumValues(INVOICE_FREQUENCIES),
  RaidKind: enumValues(RAID_KINDS),
  RaidLevel: enumValues(RAID_LEVELS),
  SecretPurpose: enumValues(SECRET_PURPOSES),
  SshAuthMethod: enumValues(SSH_AUTH_METHODS),
  SshKeyKind: enumValues(SSH_KEY_KINDS),
  ServiceCredentialKind: enumValues(SERVICE_CREDENTIAL_KINDS),
  KnockProtocol: enumValues(KNOCK_PROTOCOLS)
}
