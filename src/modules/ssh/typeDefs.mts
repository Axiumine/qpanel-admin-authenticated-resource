export const typeDefs = /* GraphQL */ `
  """
  Which of a server's two stored knock sequences: the one that opens the port, or the one that closes it.
  """
  enum KnockSequenceKind {
    OPEN
    CLOSE
  }

  """
  One port of a knock sequence.
  """
  type KnockPort {
    port: Int!
    protocol: KnockProtocol!
  }

  """
  Where a server's SSH daemon answers, and what to do before connecting.
  """
  type SshEndpoint {
    idServer: ID!

    """
    A host name, an IPv4 or an IPv6 address, lower case.
    """
    host: String!
    port: Int!

    """
    The ports to knock before connecting, in order; empty for a server that does not knock.
    """
    knockSequence: [KnockPort!]!

    """
    The ports to knock after the session, in order; empty for none.
    """
    knockCloseSequence: [KnockPort!]!

    """
    The pause between two knocks, 0 to 60000 milliseconds, or null.
    """
    knockDelayMs: Int

    """
    How long the SSH port stays open after the knock, 1 to 86400 seconds, or null when unknown.
    """
    knockOpenSeconds: Int

    """
    The SSH user of another server this one is reached through, or null when it is reached directly.
    """
    idJumpUser: ID

    """
    The hosts passed through to reach this one, the one reached directly first; empty without a jump user. Read for one server.
    """
    jumps: [SshHop!]!

    """
    ISO 8601, UTC.
    """
    createdAt: String!

    """
    ISO 8601, UTC.
    """
    updatedAt: String!
  }

  """
  One host passed through: its SSH endpoint and the user that logs in there. What a connection command needs, and no secret.
  """
  type SshHop {
    idServer: ID!
    serverName: String!
    idUser: ID!
    username: String!
    host: String!
    port: Int!

    """
    The file locations of the user's keys that have one, by label, then those of their shared identities, by label. A location
    named twice appears once.
    """
    keyLocations: [String!]!
    knockSequence: [KnockPort!]!
    knockCloseSequence: [KnockPort!]!
    knockDelayMs: Int
  }

  """
  An SSH user another server can be reached through.
  """
  type SshJumpUser {
    idUser: ID!
    username: String!
    idServer: ID!
    serverName: String!
    datacenterName: String!
  }

  """
  A key of an SSH user. No operation answers a private key, a passphrase or a PIN: the secret ids are what revealSecret takes.
  """
  type SshKey {
    id: ID!
    idSshUser: ID!
    kind: SshKeyKind!

    """
    1 to 100 characters, unique among the user's keys.
    """
    label: String!

    """
    One line: type, base64 and an optional comment. Or null.
    """
    publicKey: String

    """
    The certificate line of a CERTIFICATE key, or null.
    """
    certificate: String

    """
    Where the private key file is on the computer that connects (~/.ssh/id_ed25519), or null.
    """
    location: String
    hasPrivateKey: Boolean!
    privateKeySecretId: ID
    hasPassphrase: Boolean!
    passphraseSecretId: ID
    hasPin: Boolean!
    pinSecretId: ID

    """
    ISO 8601, UTC.
    """
    createdAt: String!

    """
    ISO 8601, UTC.
    """
    updatedAt: String!
  }

  """
  One way to log in: its steps in order, with what that way alone uses. No operation answers its password or its one-time-code
  secret.
  """
  type SshLogin {
    id: ID!

    """
    The steps, in the order the server asks them.
    """
    methods: [SshAuthMethod!]!
    hasPassword: Boolean!
    passwordSecretId: ID

    """
    The secret a one-time code is made from (a TOTP secret or an otpauth URI).
    """
    hasOtp: Boolean!
    otpSecretId: ID
    notes: String
  }

  """
  An account of a server's SSH daemon.
  """
  type SshUser {
    id: ID!
    idServer: ID!
    username: String!

    """
    The ways to log in, in order: any one of them is enough.
    """
    logins: [SshLogin!]!

    """
    By label, ignoring case.
    """
    keys: [SshKey!]!

    """
    The shared identities the user logs in with besides their own keys, by label, ignoring case.
    """
    identities: [SshIdentity!]!

    """
    The shell the account runs (/bin/bash), or null.
    """
    shell: String
    notes: String

    """
    The account's own password (console, su, sudo), besides those of its ways to log in.
    """
    hasPassword: Boolean!
    passwordSecretId: ID

    """
    ISO 8601, UTC.
    """
    createdAt: String!

    """
    ISO 8601, UTC.
    """
    updatedAt: String!
  }

  """
  A key that several SSH users share, kept once. It has the fields of SshKey. No operation answers a private key, a passphrase or a
  PIN: the secret ids are what revealSecret takes.
  """
  type SshIdentity {
    id: ID!
    kind: SshKeyKind!

    """
    1 to 100 characters, unique among the identities.
    """
    label: String!

    """
    One line: type, base64 and an optional comment. Or null.
    """
    publicKey: String

    """
    The certificate line of a CERTIFICATE key, or null.
    """
    certificate: String

    """
    Where the private key file is on the computer that connects (~/.ssh/id_ed25519), or null.
    """
    location: String
    hasPrivateKey: Boolean!
    privateKeySecretId: ID
    hasPassphrase: Boolean!
    passphraseSecretId: ID
    hasPin: Boolean!
    pinSecretId: ID

    """
    How many SSH users have it.
    """
    userCount: Int!

    """
    ISO 8601, UTC.
    """
    createdAt: String!

    """
    ISO 8601, UTC.
    """
    updatedAt: String!
  }

  """
  One page of shared identities and how many match in all.
  """
  type SshIdentityPage {
    items: [SshIdentity!]!
    total: Int!
  }

  """
  Another address of a server, besides the host of its SSH endpoint: a private network, a VPN, an IPv6 address.
  """
  type SshAddress {
    id: ID!

    """
    1 to 100 characters, unique among the server's addresses.
    """
    label: String!

    """
    A host name, an IPv4 or an IPv6 address, lower case.
    """
    host: String!
    port: Int!
  }

  """
  A host key a server answers with, as known_hosts holds it.
  """
  type SshHostKey {
    id: ID!

    """
    One line: the type and the base64, with no comment.
    """
    publicKey: String!

    """
    The type the line starts with (ssh-ed25519, ssh-rsa, ecdsa-sha2-nistp256...).
    """
    keyType: String!

    """
    SHA256:..., as ssh-keygen -l prints it.
    """
    fingerprint: String!

    """
    ISO 8601, UTC.
    """
    createdAt: String!
  }

  extend type Server {
    """
    The other addresses of the server, in the order they were given.
    """
    sshAddresses: [SshAddress!]!

    """
    The host keys recorded for it, the oldest first.
    """
    sshHostKeys: [SshHostKey!]!

    """
    Where its SSH daemon answers, or null when none is recorded.
    """
    sshEndpoint: SshEndpoint

    """
    Its SSH users, by username ignoring case.
    """
    sshUsers: [SshUser!]!
  }

  input KnockPortInput {
    port: Int!
    protocol: KnockProtocol! = TCP
  }

  """
  The whole SSH endpoint of a server: what is left out takes its default. host is a host name or an address, up to 253
  characters; port 1 to 65535. knockSequence and knockCloseSequence are up to 16 ports each; knockCloseSequence, knockDelayMs
  (0 to 60000) and knockOpenSeconds (1 to 86400) need a knockSequence. idJumpUser is a user of another server that has an
  endpoint, and the route it makes must not come back to this server.
  """
  input SshEndpointInput {
    host: String!
    port: Int = 22
    knockSequence: [KnockPortInput!]
    knockCloseSequence: [KnockPortInput!]
    knockDelayMs: Int
    knockOpenSeconds: Int
    idJumpUser: ID
  }

  """
  One other address of a server. label is 1 to 100 characters; host is a host name or an address, as an endpoint's; port 1 to
  65535.
  """
  input SshAddressInput {
    label: String!
    host: String!
    port: Int = 22
  }

  """
  A new key of a user, or a new shared identity. publicKey and certificate are one line each ("type base64 comment", up to 16384 characters); certificate is for
  CERTIFICATE keys only and its type ends in -cert-v01@openssh.com. location is up to 512 characters, with no double quote, not
  starting with a hyphen. privateKey, passphrase and pin are written, never read, and stored encrypted (1 byte to 64 KB); pin is
  for SECURITY_KEY keys only. A private key's line ends become LF and it ends with one.
  """
  input SshKeyInput {
    kind: SshKeyKind!
    label: String!
    publicKey: String
    certificate: String
    location: String
    privateKey: String
    passphrase: String
    pin: String
  }

  """
  A patch of a key or of a shared identity: a field left out is unchanged; null clears it (label takes none). The kind does not
  change.
  """
  input SshKeyUpdateInput {
    label: String
    publicKey: String
    certificate: String
    location: String
    privateKey: String
    passphrase: String
    pin: String
  }

  """
  A way to log in of a new user. methods is 1 to 4 steps, each but PUBLICKEY at most once. password and otp are
  written, never read, and stored encrypted (1 byte to 64 KB, kept exactly as typed). notes is up to 10000 characters.
  """
  input SshLoginInput {
    methods: [SshAuthMethod!]!
    password: String
    otp: String
    notes: String
  }

  """
  A way to log in as the user is to have it, with the rules of SshLoginInput. id names a way the user has, which keeps what it
  stores: password, otp or notes left out is unchanged, and null removes it. A way without an id is a new one.
  """
  input SshLoginUpdateInput {
    id: ID
    methods: [SshAuthMethod!]!
    password: String
    otp: String
    notes: String
  }

  """
  A new SSH user. username is 1 to 128 letters, digits and _ . @ \\ $ -, starting with a letter, a digit or _. logins is 1 to 8
  ways, no way twice. keys is up to 16 keys made with the user: all or nothing. shell, one line of at most 255 characters,
  password, the account's own, and notes are optional.
  """
  input SshUserInput {
    idServer: ID!
    username: String!
    logins: [SshLoginInput!]!
    keys: [SshKeyInput!]
    shell: String
    password: String
    notes: String
  }

  """
  A patch: a field left out is unchanged; username and logins take no null, and null removes the shell, password or notes. logins is the whole list, in order, with the rules of
  SshUserInput: a way of the user it does not name is deleted, secrets included. An id that is not a way of this user, or that
  is named twice, is BAD_USER_INPUT.
  """
  input SshUserUpdateInput {
    username: String
    logins: [SshLoginUpdateInput!]
    shell: String
    password: String
    notes: String
  }

  extend type Query {
    """
    The users the server can be reached through: those of the other servers that have an SSH endpoint and whose own route does
    not pass this server, by server name, then username. Errors: NOT_FOUND (no id).
    """
    sshJumpUsers(idServer: ID!): [SshJumpUser!]!

    """
    The shared identities by label, ignoring case. search matches the label. limit is 1 to 100.
    """
    sshIdentities(search: String, limit: Int = 25, offset: Int = 0): SshIdentityPage!

    """
    One shared identity. Errors: NOT_FOUND.
    """
    sshIdentity(id: ID!): SshIdentity!
  }

  extend type Mutation {
    """
    Writes the server's SSH endpoint, new or in place of the one it has. Errors: NOT_FOUND (no such server), BAD_USER_INPUT (a
    field is refused, or the jump user).
    """
    setSshEndpoint(idServer: ID!, input: SshEndpointInput!): SshEndpoint!

    """
    Answers true. Errors: NOT_FOUND (no endpoint), CONFLICT (the route to another server jumps through a user of this one).
    """
    deleteSshEndpoint(idServer: ID!): Boolean!

    """
    Sends the server's stored knock sequence (OPEN) or closing sequence (CLOSE) from the machine qPanel runs on to the host of its
    SSH endpoint: each TCP port as a connection attempt, each UDP port as one empty datagram, in the stored order with the stored
    pause between two knocks. Nothing but the server and which of its two sequences comes from the caller. Answers true when the
    packets were sent, which does not prove that the port opened, and false when they could not be sent (the host name does not
    resolve, or this machine has no route to it). At most 10 calls a minute per login (RATE_LIMITED); every call that sends is
    audited. Errors: NOT_FOUND (no SSH endpoint: no such server, or a server with none), BAD_USER_INPUT (the server is reached
    through a jump user, the sequence is empty, or its pauses are too long to send within 30 seconds), RATE_LIMITED.
    """
    knockServer(idServer: ID!, sequence: KnockSequenceKind! = OPEN): Boolean!

    """
    Writes the whole list of the server's other addresses, at most 8, in the order given; an empty list removes them all. The ids
    are new ones. The addresses go with the SSH endpoint, so a server needs one first. Errors: NOT_FOUND (no SSH endpoint: no
    such server, or none recorded), BAD_USER_INPUT, CONFLICT (two addresses share a label).
    """
    setSshAddresses(idServer: ID!, addresses: [SshAddressInput!]!): [SshAddress!]!

    """
    publicKey is one host key line, "type base64"; a comment after it is not kept, and what is kept is up to 2048 characters.
    Errors: NOT_FOUND (no such server), BAD_USER_INPUT, CONFLICT (the server already has this key).
    """
    addSshHostKey(idServer: ID!, publicKey: String!): SshHostKey!

    """
    Answers true. Errors: NOT_FOUND.
    """
    deleteSshHostKey(id: ID!): Boolean!

    """
    A key many users can share, with the rules of SshKeyInput. Errors: BAD_USER_INPUT, CONFLICT (the label is taken).
    """
    createSshIdentity(input: SshKeyInput!): SshIdentity!

    """
    Errors: NOT_FOUND, BAD_USER_INPUT, CONFLICT (the label is taken).
    """
    updateSshIdentity(id: ID!, input: SshKeyUpdateInput!): SshIdentity!

    """
    Its secrets go with it. Answers true. Errors: NOT_FOUND, CONFLICT (a user has it: take it from them first).
    """
    deleteSshIdentity(id: ID!): Boolean!

    """
    Replaces the shared identities of the user, at most 16; an id named twice counts once, and an empty list takes them all away.
    Errors: NOT_FOUND (no such user), BAD_USER_INPUT (an id that names no identity, or too many).
    """
    setSshUserIdentities(idSshUser: ID!, idIdentities: [ID!]!): SshUser!

    """
    Errors: NOT_FOUND (no such server), BAD_USER_INPUT, CONFLICT (the username is taken on the server, or two keys share a label).
    """
    createSshUser(input: SshUserInput!): SshUser!

    """
    Errors: NOT_FOUND, BAD_USER_INPUT, CONFLICT (the username is taken on the server).
    """
    updateSshUser(id: ID!, input: SshUserUpdateInput!): SshUser!

    """
    Its keys go with it, secrets included. Answers true. Errors: NOT_FOUND, CONFLICT (a server's route jumps through it).
    """
    deleteSshUser(id: ID!): Boolean!

    """
    Errors: NOT_FOUND (no such user), BAD_USER_INPUT, CONFLICT (the label is taken for the user).
    """
    createSshKey(idSshUser: ID!, input: SshKeyInput!): SshKey!

    """
    Errors: NOT_FOUND, BAD_USER_INPUT, CONFLICT (the label is taken for the user).
    """
    updateSshKey(id: ID!, input: SshKeyUpdateInput!): SshKey!

    """
    Its secrets go with it. Answers true. Errors: NOT_FOUND.
    """
    deleteSshKey(id: ID!): Boolean!
  }
`
