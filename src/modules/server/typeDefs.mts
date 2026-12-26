export const typeDefs = /* GraphQL */ `
  """
  A machine in a datacenter that services run on.
  """
  type Server {
    id: ID!
    idDatacenter: ID!
    datacenterName: String!

    """
    1 to 100 characters, unique within its datacenter, ignoring case.
    """
    name: String!
    notes: String

    """
    The public addresses of each family, in the order they were given, in canonical form. Empty for none.
    """
    publicIpv4: [String!]!
    publicIpv6: [String!]!

    """
    The private addresses of each family, in the same form.
    """
    privateIpv4: [String!]!
    privateIpv6: [String!]!

    """
    The floating addresses, IPv4 and IPv6 in one list, in the same form.
    """
    floatingIps: [String!]!

    """
    At least 1, or null when not known, like ramGb.
    """
    cpuCount: Int
    ramGb: Int

    """
    The disks that are in no RAID group, in the order they were given. Empty for none.
    """
    disks: [ServerDisk!]!

    """
    The RAID groups, in the order they were given, each with its own disks. Empty for none.
    """
    raidGroups: [ServerRaidGroup!]!

    """
    What a month of the server costs, in hundredths of monthlyPriceCurrency.
    """
    monthlyPriceCents: Int

    """
    The currency of monthlyPriceCents, EUR unless another was given.
    """
    monthlyPriceCurrency: Currency!

    """
    How many months a renewal covers: 1, 2, 4, 6, 12, 24, 36 or 48.
    """
    renewalMonths: Int

    """
    A day the server renews, YYYY-MM-DD: renewalMonths count from it.
    """
    renewalDate: String

    """
    The first renewal, today (UTC) or later, YYYY-MM-DD: renewalDate or a whole number of renewalMonths after it, each counted
    from renewalDate, on the last day of a month that has no such day. Null until both are known.
    """
    nextRenewalOn: String

    """
    The ISO image the server was installed from.
    """
    isoImage: IsoImage

    """
    ISO 8601, UTC.
    """
    createdAt: String!

    """
    ISO 8601, UTC.
    """
    updatedAt: String!
  }

  type ServerDisk {
    sizeGb: Int!
    technology: DiskTechnology!
  }

  input ServerDiskInput {
    sizeGb: Int!
    technology: DiskTechnology!
  }

  type ServerRaidGroup {
    kind: RaidKind!
    level: RaidLevel!
    disks: [ServerDisk!]!
  }

  input ServerRaidGroupInput {
    kind: RaidKind!
    level: RaidLevel!
    disks: [ServerDiskInput!]!
  }

  """
  One page of servers and how many match in all.
  """
  type ServerPage {
    items: [Server!]!
    total: Int!
  }

  """
  What servers can be sorted by. Text is compared case-insensitively.
  """
  enum ServerSortField {
    NAME
    DATACENTER_NAME
    CREATED_AT
    UPDATED_AT
  }

  input ServerSort {
    field: ServerSortField!
    direction: SortDirection! = ASC
  }

  """
  A new server. name is 1 to 100 characters, unique within its datacenter ignoring case (else CONFLICT). notes is up to 10000
  characters, blank or null for none. The datacenter must exist, else NOT_FOUND. publicIpv4, publicIpv6, privateIpv4 and
  privateIpv6 each take up to 32 addresses of their family, none twice in one list, with no netmask or zone id (else
  BAD_USER_INPUT); floatingIps takes the same, of either family; left out or null for none.
  cpuCount and ramGb are at least 1, monthlyPriceCents at least 0 and in hundredths of monthlyPriceCurrency (EUR when left
  out or null), renewalMonths 1, 2, 4, 6, 12, 24, 36 or 48; disks, those in no RAID group, takes up to 64, each of at least
  1 GB; renewalDate is a YYYY-MM-DD date that exists; idIsoImage names an ISO image (else BAD_USER_INPUT). raidGroups takes
  up to 16, with up to 64 disks among them, each group with at least the disks of its level: 2 for RAID0 and RAID1, 3 for
  RAID5, 4 for RAID6 and RAID10, 6 for RAID50, 8 for RAID60 (else BAD_USER_INPUT). Each is left out or null for none.
  """
  input ServerInput {
    idDatacenter: ID!
    name: String!
    notes: String
    publicIpv4: [String!]
    publicIpv6: [String!]
    privateIpv4: [String!]
    privateIpv6: [String!]
    floatingIps: [String!]
    cpuCount: Int
    ramGb: Int
    disks: [ServerDiskInput!]
    raidGroups: [ServerRaidGroupInput!]
    monthlyPriceCents: Int
    monthlyPriceCurrency: Currency
    renewalMonths: Int
    renewalDate: String
    idIsoImage: ID
  }

  """
  A patch: a field left out is unchanged; notes takes null (or a blank text), which clears it, and so does null for a field of
  the hardware, the price or the ISO image; null puts monthlyPriceCurrency back to EUR. An address list, disks or raidGroups,
  when given, replaces the whole list; null or [] empties it. disks and raidGroups are replaced apart: one leaves the disks of
  the other as they are. A server does not move to another datacenter.
  """
  input ServerUpdateInput {
    name: String
    notes: String
    publicIpv4: [String!]
    publicIpv6: [String!]
    privateIpv4: [String!]
    privateIpv6: [String!]
    floatingIps: [String!]
    cpuCount: Int
    ramGb: Int
    disks: [ServerDiskInput!]
    raidGroups: [ServerRaidGroupInput!]
    monthlyPriceCents: Int
    monthlyPriceCurrency: Currency
    renewalMonths: Int
    renewalDate: String
    idIsoImage: ID
  }

  extend type Query {
    """
    A page of the servers of one datacenter (idDatacenter), of every datacenter of one provider (idDatacenterProvider), or of all
    of them, which is the picker of a service; given both ids, a server matches both. search matches the
    server's name and its datacenter's name anywhere in them, ignoring case (% and _ match themselves); sort defaults to
    DATACENTER_NAME ASC, NAME ASC (see SortDirection); limit is 1 to 100; ties are broken by id, so pages are stable. An id
    that names no datacenter or provider answers an empty page. Errors: BAD_USER_INPUT.
    """
    servers(
      idDatacenter: ID
      idDatacenterProvider: ID
      search: String
      sort: [ServerSort!]
      limit: Int = 25
      offset: Int = 0
    ): ServerPage!

    """
    One server. Errors: NOT_FOUND.
    """
    server(id: ID!): Server!
  }

  extend type Mutation {
    """
    Errors: NOT_FOUND (no such datacenter), BAD_USER_INPUT (a field is refused), CONFLICT (the name is taken in the datacenter).
    """
    createServer(input: ServerInput!): Server!

    """
    Errors: NOT_FOUND, BAD_USER_INPUT, CONFLICT (the name is taken in the datacenter).
    """
    updateServer(id: ID!, input: ServerUpdateInput!): Server!

    """
    Its SSH endpoint, users and keys go with it, secrets included. Answers true. Errors: NOT_FOUND, CONFLICT (a service or a
    database node still runs on it, or the SSH route to another server jumps through one of its users).
    """
    deleteServer(id: ID!): Boolean!
  }
`
