import { DB_ENGINES, DB_TOPOLOGIES, ENVIRONMENTS, INVOICE_FREQUENCIES } from '@thedoctorweb_agency/qpanel-common/db/schema'
import { SECRET_PURPOSES } from '@thedoctorweb_agency/qpanel-common/encryption/secretCipher'

/**
 * A GraphQL enum maps its upper-case names to the values the database stores: `{ ONE_OFF: 'one_off' }`. Resolvers answer and
 * receive the stored value (`'one_off'`), and GraphQL shows the name. Built from qpanel-common's lists of the database enums and of
 * the secret purposes, so a value one of them gains must be added to the SDL in `base.mts` too (the schema refuses a mapping the
 * SDL lacks, and a test compares both). A dot, which a GraphQL name cannot hold, is an underscore in the name.
 */
function enumValues<Value extends string>(values: readonly Value[]): Record<string, Value> {
  return Object.fromEntries(values.map((value) => [value.replace('.', '_').toUpperCase(), value]))
}

/** The resolver map of the enums of `base.mts`. */
export const ENUM_RESOLVERS = {
  Environment: enumValues(ENVIRONMENTS),
  DbEngine: enumValues(DB_ENGINES),
  DbTopology: enumValues(DB_TOPOLOGIES),
  InvoiceFrequency: enumValues(INVOICE_FREQUENCIES),
  SecretPurpose: enumValues(SECRET_PURPOSES)
}
