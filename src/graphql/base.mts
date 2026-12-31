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
  A range of calendar days, YYYY-MM-DD in UTC, both included, for a list's filter. Either end may be left out; a blank one is as
  absent as null, and a text that is no calendar date is BAD_USER_INPUT. from after to keeps nothing.
  """
  input DayRange {
    from: String
    to: String
  }

  """
  A range of whole numbers, both ends included, for a list's filter. Either end may be left out, and a row with no value is outside
  every range.
  """
  input IntRange {
    min: Int
    max: Int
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
  A public domain, or a LAN website: a name served only on the owner's own network.
  """
  enum DomainKind {
    PUBLIC
    LAN
  }

  """
  What a stored secret is: the password of a management account or of a user of an application database; an SSH user's password
  or one-time-code secret; the private key, passphrase or security-key PIN of an SSH key or of a shared SSH identity; the secret
  of a service credential; the password of a datacenter provider.
  """
  enum SecretPurpose {
    DB_ACCOUNT_PASSWORD
    APP_DATABASE_USER_PASSWORD
    SSH_USER_PASSWORD
    SSH_USER_OTP
    SSH_KEY_PRIVATE_KEY
    SSH_KEY_PASSPHRASE
    SSH_KEY_PIN
    SERVICE_CREDENTIAL_SECRET
    SSH_IDENTITY_PRIVATE_KEY
    SSH_IDENTITY_PASSPHRASE
    SSH_IDENTITY_PIN
    DATACENTER_PROVIDER_PASSWORD
    SYSTEM_USER_PASSWORD
  }

  """
  One step of an SSH login, as sshd's AuthenticationMethods names it: PUBLICKEY, PASSWORD, KEYBOARD_INTERACTIVE (the prompt a
  one-time code or a push approval answers), GSSAPI_WITH_MIC (a Kerberos ticket) or HOSTBASED (the key of the client machine).
  """
  enum SshAuthMethod {
    PUBLICKEY
    PASSWORD
    KEYBOARD_INTERACTIVE
    GSSAPI_WITH_MIC
    HOSTBASED
  }

  """
  KEY is a key file, SECURITY_KEY a key held by a FIDO2 security key or passkey (the sk- key types), CERTIFICATE a key with a
  certificate signed by the certificate authority the server trusts.
  """
  enum SshKeyKind {
    KEY
    SECURITY_KEY
    CERTIFICATE
  }

  """
  Whether the CPUs of a server are virtual or physical.
  """
  enum CpuKind {
    VIRTUAL
    PHYSICAL
  }

  """
  What a disk of a server is.
  """
  enum DiskTechnology {
    HDD
    SATA
    NVME
  }

  """
  The currency of a server's monthly price.
  """
  enum Currency {
    EUR
    USD
    GBP
    CHF
  }

  """
  Who runs a RAID group: a controller (HARDWARE) or the operating system (SOFTWARE).
  """
  enum RaidKind {
    HARDWARE
    SOFTWARE
  }

  """
  The level of a RAID group.
  """
  enum RaidLevel {
    RAID0
    RAID1
    RAID5
    RAID6
    RAID10
    RAID50
    RAID60
  }

  """
  What a credential of a service is for.
  """
  enum ServiceCredentialKind {
    CONTROL_PANEL
    SFTP
    FTP
    API_KEY
    OTHER
  }

  """
  The protocol of one port of a knock sequence.
  """
  enum KnockProtocol {
    TCP
    UDP
  }

  """
  The database engines qPanel keeps instances of.
  """
  enum DbEngine {
    MONGODB
    REDIS
    POSTGRES
    MYSQL
    NEO4J
    QDRANT
  }

  """
  How a database instance is laid out. Which ones an engine has is the instance's rule (MongoDB: STANDALONE, REPLICA_SET, SHARDED;
  Redis: STANDALONE, REPLICA_SET, CLUSTER, SENTINEL; PostgreSQL and MySQL: STANDALONE, REPLICA_SET, CLUSTER; Neo4j and Qdrant:
  STANDALONE, CLUSTER). A STANDALONE instance has exactly one node.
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
