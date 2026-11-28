/**
 * The root types of the schema. Domain modules extend them (`extend type Query`, `extend type Mutation`), and none redeclares them.
 *
 * ⚠️ **A schema whose modules add no mutation does not validate**: an object type with no fields is an error. `type Mutation`
 * came with the first module that has one (`account`, `changePassword`), so a schema built from modules with no mutation
 * needs a module that has one (the unit tests that build their own list include `accountModule`).
 */
export const BASE_TYPE_DEFS = /* GraphQL */ `
  type Query
  type Mutation

  """
  The direction of a list's \`sort\` argument. Every list names its own sortable fields (an enum of its own) and takes this one.
  """
  enum SortDirection {
    ASC
    DESC
  }

  """
  Where a piece of infrastructure runs. A subdomain and, later, a database instance carry one.
  """
  enum Environment {
    DEVELOPMENT
    TESTING
    STAGING
    PRODUCTION
  }

  """
  How often a priced item is invoiced. The price is the amount of each invoice: EUR 10 invoiced MONTHLY is 10 a month, and
  ONE_OFF is invoiced once.
  """
  enum InvoiceFrequency {
    MONTHLY
    QUARTERLY
    SEMIANNUAL
    ANNUAL
    ONE_OFF
  }
`
