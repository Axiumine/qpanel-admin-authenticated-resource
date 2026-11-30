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
  The direction of one entry of a list's \`sort\` argument. Every list names its own sortable fields (an enum of its own) and takes
  this one. The entries apply in order, and naming a field twice is BAD_USER_INPUT; null or an empty list is the list's default order.
  Text is compared case-insensitively, a row with no value comes last in either direction, and the rows still equal after the last
  entry are ordered by id in its direction.
  """
  enum SortDirection {
    ASC
    DESC
  }

  """
  Where a piece of infrastructure runs. A subdomain may carry one; a database instance serves one or more.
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

  """
  What a stored secret is: the password of a management account, or of a user of an application database.
  """
  enum SecretPurpose {
    DB_ACCOUNT_PASSWORD
    APP_DATABASE_USER_PASSWORD
  }

  """
  The database engines qPanel keeps instances of.
  """
  enum DbEngine {
    MONGODB
    REDIS
    POSTGRES
    MYSQL
  }

  """
  How a database instance is laid out. Which ones an engine has is the instance's rule (MongoDB: STANDALONE, REPLICA_SET, SHARDED;
  Redis: STANDALONE, REPLICA_SET, CLUSTER, SENTINEL; PostgreSQL and MySQL: STANDALONE, REPLICA_SET, CLUSTER).
  """
  enum DbTopology {
    STANDALONE
    REPLICA_SET
    SHARDED
    CLUSTER
    SENTINEL
  }

  """
  A JSON object, as it is in the request and the answer. The operation that takes one says what it may hold.
  """
  scalar JSONObject
`
