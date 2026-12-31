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
    The reverse DNS names of the public addresses that have one, IPv4 before IPv6, each by its value.
    """
    publicReverseDns: [ServerReverseDns!]!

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
    The model of the machine, 1 to 100 characters.
    """
    model: String

    """
    Whether the CPUs are virtual or physical, when known.
    """
    cpuKind: CpuKind

    """
    The one CPU model of the machine, 1 to 100 characters.
    """
    cpuModel: String

    """
    The virtual CPUs of a virtual one, the sockets of a physical one. At least 1, or null when not known, like ramGb.
    """
    cpuCount: Int

    """
    The cores and the threads of each socket of a physical CPU; null for any other.
    """
    cpuCores: Int
    cpuThreads: Int
    ramGb: Int

    """
    The network cards, in the order they were given. Empty for none.
    """
    networkCards: [ServerNetworkCard!]!

    """
    The disks that are in no RAID group, in the order they were given. Empty for none.
    """
    disks: [ServerDisk!]!

    """
    The RAID groups, in the order they were given, each with its own disks. Empty for none.
    """
    raidGroups: [ServerRaidGroup!]!

    """
    One entry per model, in the order they were given. Empty for none.
    """
    gpus: [ServerGpu!]!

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
    The first renewal, today (UTC) or later, YYYY-MM-DD: a whole number of renewalMonths (at least one) after the day the server
    was bought (createdAt, UTC), each counted from that day, on the last day of a month that has no such day. Null until
    renewalMonths is known.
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

  type ServerReverseDns {
    """
    One of publicIpv4 or publicIpv6, in the same form.
    """
    address: String!

    """
    A domain name in its A-label form, with no final dot.
    """
    name: String!
  }

  input ServerReverseDnsInput {
    address: String!
    name: String!
  }

  """
  nvmeGen is the PCIe generation of an NVMe disk, sataSpeedMbps the link speed of a SATA one in megabits a second.
  """
  type ServerDisk {
    sizeGb: Int!
    technology: DiskTechnology!
    model: String
    nvmeGen: Int
    sataSpeedMbps: Int
  }

  input ServerDiskInput {
    sizeGb: Int!
    technology: DiskTechnology!
    model: String
    nvmeGen: Int
    sataSpeedMbps: Int
  }

  """
  A network card: how many ports it has, the speed of each in megabits a second, and its model.
  """
  type ServerNetworkCard {
    ports: Int!
    speedMbps: Int!
    model: String
  }

  input ServerNetworkCardInput {
    ports: Int!
    speedMbps: Int!
    model: String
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
  The GPUs of one model in a server: the model, its name and how many of it.
  """
  type ServerGpu {
    idGpu: ID!
    name: String!
    quantity: Int!
  }

  input ServerGpuInput {
    idGpu: ID!
    quantity: Int!
  }

  """
  One page of servers and how many match in all.
  """
  type ServerPage {
    items: [Server!]!
    total: Int!
  }

  """
  What servers can be sorted by. Text is compared case-insensitively. ISO_IMAGE is the name of the server's ISO image and DISK_GB
  what all of its disks hold together; a server with no value for the field comes last.
  """
  enum ServerSortField {
    NAME
    DATACENTER_NAME
    ISO_IMAGE
    CPU_COUNT
    RAM_GB
    DISK_GB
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
  BAD_USER_INPUT), but for an entry of publicIpv6, which may carry a prefix length (2001:db8::/64); floatingIps takes the
  same, of either family; left out or null for none.
  cpuCount and ramGb are at least 1, monthlyPriceCents at least 0 and in hundredths of monthlyPriceCurrency (EUR when left
  out or null), renewalMonths 1, 2, 4, 6, 12, 24, 36 or 48; disks, those in no RAID group, takes up to 64, each of at least
  1 GB; idIsoImage names an ISO image (else BAD_USER_INPUT). raidGroups takes
  up to 16, with up to 64 disks among them, each group with at least the disks of its level: 2 for RAID0 and RAID1, 3 for
  RAID5, 4 for RAID6 and RAID10, 6 for RAID50, 8 for RAID60; gpus takes up to 16 models, none twice, each with a quantity of
  1 to 64 and an idGpu that names a GPU model (else BAD_USER_INPUT). Each is left out or null for none.
  model and cpuModel are up to 100 characters, blank or null for none. cpuKind PHYSICAL takes cpuCount (the sockets), cpuCores
  and cpuThreads (of each socket), all three; cpuCores and cpuThreads go with no other kind (else BAD_USER_INPUT). A disk takes a
  model of up to 100 characters, nvmeGen (1 to 7) on NVME alone and sataSpeedMbps (at least 1) on SATA alone. networkCards takes
  up to 16, each with 1 to 128 ports, a speedMbps of at least 1 and a model of up to 100 characters.
  publicReverseDns takes the reverse DNS names, one per address at most, each address one of publicIpv4 or publicIpv6 of the
  server and each name a domain name, else BAD_USER_INPUT. A name goes with its address when the address leaves its list.
  createdOn is the day the server was bought, a YYYY-MM-DD date that exists (else BAD_USER_INPUT): createdAt is on that day,
  UTC, and keeps its time of day; left out or null for today.
  """
  input ServerInput {
    idDatacenter: ID!
    name: String!
    notes: String
    publicIpv4: [String!]
    publicIpv6: [String!]
    publicReverseDns: [ServerReverseDnsInput!]
    privateIpv4: [String!]
    privateIpv6: [String!]
    floatingIps: [String!]
    model: String
    cpuKind: CpuKind
    cpuModel: String
    cpuCount: Int
    cpuCores: Int
    cpuThreads: Int
    ramGb: Int
    networkCards: [ServerNetworkCardInput!]
    disks: [ServerDiskInput!]
    raidGroups: [ServerRaidGroupInput!]
    gpus: [ServerGpuInput!]
    monthlyPriceCents: Int
    monthlyPriceCurrency: Currency
    renewalMonths: Int
    idIsoImage: ID
    createdOn: String
  }

  """
  A patch: a field left out is unchanged; notes takes null (or a blank text), which clears it, and so does null for a field of
  the hardware, the price or the ISO image; null puts monthlyPriceCurrency back to EUR. An address list, publicReverseDns,
  disks, raidGroups, gpus or networkCards, when given, replaces the whole list; null or [] empties it. disks and raidGroups are replaced
  apart: one leaves the disks of the other as they are. A server does not move to another datacenter.
  createdOn moves createdAt to that day at the same time of day; null, like a field left out, keeps it.
  """
  input ServerUpdateInput {
    name: String
    notes: String
    publicIpv4: [String!]
    publicIpv6: [String!]
    publicReverseDns: [ServerReverseDnsInput!]
    privateIpv4: [String!]
    privateIpv6: [String!]
    floatingIps: [String!]
    model: String
    cpuKind: CpuKind
    cpuModel: String
    cpuCount: Int
    cpuCores: Int
    cpuThreads: Int
    ramGb: Int
    networkCards: [ServerNetworkCardInput!]
    disks: [ServerDiskInput!]
    raidGroups: [ServerRaidGroupInput!]
    gpus: [ServerGpuInput!]
    monthlyPriceCents: Int
    monthlyPriceCurrency: Currency
    renewalMonths: Int
    idIsoImage: ID
    createdOn: String
  }

  """
  The column filters of servers. Each field given narrows the list, and all of them apply with the search and the two ids. A text
  matches anywhere in the value, ignoring case (% and _ match themselves), and a blank one is as absent as null: name matches the
  server's name or its notes, datacenterName its datacenter's name, isoImage the name of its ISO image. diskGb is what all of the server's disks hold together.
  """
  input ServerFilter {
    name: String
    datacenterName: String
    isoImage: String
    cpuCount: IntRange
    ramGb: IntRange
    diskGb: IntRange
    createdAt: DayRange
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
      filter: ServerFilter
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
