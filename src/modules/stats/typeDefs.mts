export const typeDefs = /* GraphQL */ `
  """
  How many clients the agency keeps: the ones in use and the archived ones.
  """
  type ClientCounts {
    active: Int!
    archived: Int!
  }

  """
  What one engine runs: its database instances and the nodes of all of them.
  """
  type EngineInstanceStats {
    engine: DbEngine!
    instances: Int!
    nodes: Int!
  }

  """
  The application databases of one engine in one environment, and the users of those databases. An instance that serves exactly one
  environment is counted under it; one that serves more than one is counted under shared, where environment is null, and under no
  environment, so nothing is counted twice. Every engine has a row for each of the four environments and for shared, 0 when there is
  none.
  """
  type AppDatabaseStats {
    engine: DbEngine!
    environment: Environment
    databases: Int!
    users: Int!
  }

  """
  How many domains have expired and how many expire soon, counted from today (UTC). expired is the domains whose day has passed.
  The three windows are cumulative and count from today on: within30Days is the domains that expire today or in the next 30 days,
  within60Days those in the next 60 days (the first 30 included), within90Days those in the next 90. A domain that has expired is
  in none of them.
  """
  type ExpiryStats {
    expired: Int!
    within30Days: Int!
    within60Days: Int!
    within90Days: Int!
  }

  """
  What the domains bought from one registrar bill, in euro cents. Every registrar is listed, with 0 when it has no domain. See
  RevenueStats for what the figures mean.
  """
  type RegistrarRevenue {
    id: ID!
    name: String!
    domains: Int!
    yearlyCents: Float!
    oneOffCents: Float!
  }

  """
  What one client bills, in euro cents. See RevenueStats for what the figures mean.
  """
  type ClientRevenue {
    id: ID!
    legalName: String!
    yearlyCents: Float!
    oneOffCents: Float!
  }

  """
  What the agency bills, from every priced domain and every service that has a price. Archived clients count too. yearlyCents is the
  recurring revenue of a year: each price times its invoices a year (MONTHLY 12, QUARTERLY 4, SEMIANNUAL 2, ANNUAL 1). ONE_OFF is
  invoiced once and is not part of it: oneOffCents is their total. Money is whole euro cents (a Float only so that a large sum fits).
  byRegistrar counts the domains only (a service has no registrar), most yearly revenue first. topClients is the ten clients with the
  most yearly revenue, domains and services together, and leaves out a client whose yearly revenue is 0.
  """
  type RevenueStats {
    yearlyCents: Float!
    oneOffCents: Float!
    byRegistrar: [RegistrarRevenue!]!
    topClients: [ClientRevenue!]!
  }

  """
  How many old passwords there are of one purpose.
  """
  type StaleCredentialPurposeStats {
    purpose: SecretPurpose!
    count: Int!
  }

  """
  The passwords that have not changed for more than 12 months: those whose value was last written before the same instant a year
  ago (UTC; from a 29 February, the 28 February of the year before). One changed exactly a year ago is not among them. A change of
  the master key re-wraps the key of every secret but changes no password, so it makes none of them younger. byPurpose has one
  entry for each purpose, 0 where there is none, and total is their sum.
  """
  type StaleCredentialStats {
    total: Int!
    byPurpose: [StaleCredentialPurposeStats!]!
  }

  """
  The dashboard: everything the agency keeps, counted. instances has one entry for each of the four engines, appDatabases one for
  each engine and each environment (and shared), 0 where there is none.
  """
  type GlobalStats {
    clients: ClientCounts!
    domains: Int!
    subdomains: Int!
    services: Int!
    datacenters: Int!
    instances: [EngineInstanceStats!]!
    appDatabases: [AppDatabaseStats!]!
    expiry: ExpiryStats!
    revenue: RevenueStats!
    staleCredentials: StaleCredentialStats!
  }

  """
  The domain of a client that expires first.
  """
  type NextExpiry {
    domainId: ID!
    domainName: String!

    """
    YYYY-MM-DD.
    """
    expiresOn: String!

    """
    Whole days from today (UTC) to expiresOn: negative when it has already expired.
    """
    daysToExpiry: Int!
  }

  """
  The figures of one client. appDatabases are the databases reached through the links of the client's subdomains, by the engine and
  environment of their instance (every engine and environment, 0 where there is none). yearlyCents and oneOffCents are as in
  RevenueStats, for this client's domains and services.
  """
  type ClientStats {
    domains: Int!
    subdomains: Int!
    services: Int!
    notes: Int!
    appDatabases: [AppDatabaseStats!]!
    yearlyCents: Float!
    oneOffCents: Float!

    """
    The client's domain with the earliest expiry date, one that has already expired included (daysToExpiry is negative then); ties
    go to the lowest id. Null when the client has no domain.
    """
    nextExpiry: NextExpiry
  }

  """
  How many instances run one version of an engine. version is null for the instances whose version is not known.
  """
  type EngineVersionStats {
    version: String
    instances: Int!
  }

  """
  The figures of one engine, which are 0 when nothing runs on it. datacenters is how many distinct datacenters hold a node of it,
  accounts the management accounts of its instances, clients how many distinct clients use one of its databases through a subdomain
  link. versions lists the versions in use, most instances first. appDatabases has a row for each environment (and shared).
  """
  type EngineStats {
    engine: DbEngine!
    instances: Int!
    nodes: Int!
    datacenters: Int!
    accounts: Int!
    clients: Int!
    versions: [EngineVersionStats!]!
    appDatabases: [AppDatabaseStats!]!
  }

  extend type Query {
    """
    The dashboard's figures. Read-only, and nothing is cached: every call counts again.
    """
    globalStats: GlobalStats!

    """
    The figures of one client. NOT_FOUND when there is no such client.
    """
    clientStats(id: ID!): ClientStats!

    """
    The figures of one engine.
    """
    engineStats(engine: DbEngine!): EngineStats!
  }
`
