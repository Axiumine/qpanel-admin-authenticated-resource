import { createHash } from 'node:crypto'

import { type KnockPort, parseKnockPort, parseSshLogin, type SshAuthMethod } from '@axiumine/qpanel-common/catalogues/ssh'
import type {
  SshAccessTable,
  SshHostKeyTable,
  SshIdentityTable,
  SshKeyKind,
  SshKeyTable,
  SshLoginTable,
  SshUserTable
} from '@axiumine/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

/** The endpoint as GraphQL answers it; `jumps` is read by its own resolver. */
export interface SshEndpointView {
  readonly idServer: string
  readonly host: string
  readonly port: number
  readonly knockSequence: readonly KnockPort[]
  readonly knockCloseSequence: readonly KnockPort[]
  readonly knockDelayMs: number | null
  readonly knockOpenSeconds: number | null
  readonly idJumpUser: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

/** One host passed through, with the user that logs in there. */
export interface SshHopView {
  readonly idServer: string
  readonly serverName: string
  readonly idUser: string
  readonly username: string
  readonly host: string
  readonly port: number
  readonly keyLocations: readonly string[]
  readonly knockSequence: readonly KnockPort[]
  readonly knockCloseSequence: readonly KnockPort[]
  readonly knockDelayMs: number | null
}

/** What a key of a user and a shared identity have alike. ⚠️ **No private key, passphrase, PIN or ciphertext**: only whether each is stored, and its id. */
export interface SshKeyMaterialView {
  readonly id: string
  readonly kind: SshKeyKind
  readonly label: string
  readonly publicKey: string | null
  readonly certificate: string | null
  readonly location: string | null
  readonly hasPrivateKey: boolean
  readonly privateKeySecretId: string | null
  readonly hasPassphrase: boolean
  readonly passphraseSecretId: string | null
  readonly hasPin: boolean
  readonly pinSecretId: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

/** A key of a user as GraphQL answers it. */
export interface SshKeyView extends SshKeyMaterialView {
  readonly idSshUser: string
}

/** A shared identity as GraphQL answers it, with the number of users that have it. */
export interface SshIdentityView extends SshKeyMaterialView {
  readonly userCount: number
}

/** Another address of a server. */
export interface SshAddressView {
  readonly id: string
  readonly label: string
  readonly host: string
  readonly port: number
}

/** A host key as GraphQL answers it: `keyType` and `fingerprint` are read from the line. */
export interface SshHostKeyView {
  readonly id: string
  readonly publicKey: string
  readonly keyType: string
  readonly fingerprint: string
  readonly createdAt: string
}

/** A way to log in as GraphQL answers it. ⚠️ **No password, one-time secret or ciphertext.** `idSshUser` is whose it is. */
export interface SshLoginView {
  readonly id: string
  readonly idSshUser: string
  readonly methods: readonly SshAuthMethod[]
  readonly hasPassword: boolean
  readonly passwordSecretId: string | null
  readonly hasOtp: boolean
  readonly otpSecretId: string | null
  readonly notes: string | null
}

/** A user as GraphQL answers it. `logins`, `keys` and `identities` are set when they were read with it. */
export interface SshUserView {
  readonly id: string
  readonly idServer: string
  readonly username: string
  readonly logins: readonly SshLoginView[] | undefined
  readonly keys: readonly SshKeyView[] | undefined
  readonly identities: readonly SshIdentityView[] | undefined
  readonly shell: string | null
  readonly notes: string | null
  readonly hasPassword: boolean
  readonly passwordSecretId: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

/** Stored ports as objects. The column's check constraint lets in only ports `parseKnockPort` reads. */
export function toKnockPorts(stored: readonly string[]): KnockPort[] {
  return stored.map((text) => parseKnockPort(text) as KnockPort)
}

export function toSshEndpoint(row: Selectable<SshAccessTable>): SshEndpointView {
  return {
    idServer: row.idServer,
    host: row.host,
    port: row.port,
    knockSequence: toKnockPorts(row.knockSequence),
    knockCloseSequence: toKnockPorts(row.knockCloseSequence),
    knockDelayMs: row.knockDelayMs,
    knockOpenSeconds: row.knockOpenSeconds,
    idJumpUser: row.idJumpUser,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}

function toKeyMaterial(row: Selectable<SshKeyTable> | Selectable<SshIdentityTable>): SshKeyMaterialView {
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    publicKey: row.publicKey,
    certificate: row.certificate,
    location: row.location,
    hasPrivateKey: row.idPrivateKeySecret !== null,
    privateKeySecretId: row.idPrivateKeySecret,
    hasPassphrase: row.idPassphraseSecret !== null,
    passphraseSecretId: row.idPassphraseSecret,
    hasPin: row.idPinSecret !== null,
    pinSecretId: row.idPinSecret,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}

export function toSshKey(row: Selectable<SshKeyTable>): SshKeyView {
  return { ...toKeyMaterial(row), idSshUser: row.idSshUser }
}

/** `userCount` is a `count(*)`, which PostgreSQL answers as text. */
export function toSshIdentity(row: Selectable<SshIdentityTable> & { readonly userCount: string | number }): SshIdentityView {
  return { ...toKeyMaterial(row), userCount: Number(row.userCount) }
}

/** The fingerprint `ssh-keygen -l` prints: SHA-256 of the decoded key, base64 without its padding. */
export function sshFingerprint(blob: string): string {
  return `SHA256:${createHash('sha256').update(Buffer.from(blob, 'base64')).digest('base64').replaceAll('=', '')}`
}

export function toSshHostKey(row: Pick<Selectable<SshHostKeyTable>, 'id' | 'publicKey' | 'createdAt'>): SshHostKeyView {
  // The column's check constraint lets in only `<type> <base64>`.
  const [keyType, blob] = row.publicKey.split(' ') as [string, string]

  return {
    id: row.id,
    publicKey: row.publicKey,
    keyType,
    fingerprint: sshFingerprint(blob),
    createdAt: row.createdAt.toISOString()
  }
}

export function toSshLogin(row: Selectable<SshLoginTable>): SshLoginView {
  return {
    id: row.id,
    idSshUser: row.idSshUser,
    // The column's check constraint lets in only methods `parseSshLogin` reads.
    methods: parseSshLogin(row.methods) as SshAuthMethod[],
    hasPassword: row.idPasswordSecret !== null,
    passwordSecretId: row.idPasswordSecret,
    hasOtp: row.idOtpSecret !== null,
    otpSecretId: row.idOtpSecret,
    notes: row.notes
  }
}

export function toSshUser(
  row: Selectable<SshUserTable>,
  logins?: readonly SshLoginView[],
  keys?: readonly SshKeyView[],
  identities?: readonly SshIdentityView[]
): SshUserView {
  return {
    id: row.id,
    idServer: row.idServer,
    username: row.username,
    shell: row.shell,
    notes: row.notes,
    hasPassword: row.idPasswordSecret !== null,
    passwordSecretId: row.idPasswordSecret,
    // `SshUser.logins`, `SshUser.keys` and `SshUser.identities` read them when the row does not carry them.
    logins,
    keys,
    identities,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
