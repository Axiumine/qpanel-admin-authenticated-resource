import {
  checkSshLogins,
  formatKnockPort,
  formatSshLogin,
  isKnockPort,
  isSshUsername,
  KNOCK_MAX_DELAY_MS,
  KNOCK_MAX_OPEN_SECONDS,
  KNOCK_MAX_PORTS,
  type KnockPort,
  type SshAuthMethod
} from '@axiumine/qpanel-common/catalogues/ssh'
import type { SshKeyKind } from '@axiumine/qpanel-common/db/schema'

import { AppError } from '../../errors/appError.mts'
import { readReferenceId } from '../../input/id.mts'
import { ifGiven, orInvalid, readNotes, readOptionalText, readRequiredText } from '../../input/text.mts'
import { readHost } from '../dbInstance/input.mts'
import { readPassword } from '../secret/plaintext.mts'

/** The caps of SSH access. The columns are unbounded; these are the limits of this service, and the SPA's. */
export const SSH_KEY_LABEL_MAX = 100
export const SSH_KEY_LOCATION_MAX = 512
export const SSH_PUBLIC_KEY_MAX = 16_384
/** The comment at the end of a key line (`user@host`, a date, a name): a few words, not a place to keep text. */
export const SSH_KEY_COMMENT_MAX = 256
/** A shell is a path or a name on one line: no control character. */
export const SSH_SHELL_MAX = 255
const SHELL = /^\P{Cc}*$/u
export const SSH_KEYS_PER_USER_CREATE_MAX = 16
export const SSH_IDENTITIES_PER_USER_MAX = 16
/** `ssh_address_position_range`: places 0 to 7. */
export const SSH_ADDRESSES_MAX = 8
export const SSH_ADDRESS_LABEL_MAX = 100
/** `ssh_host_key_public_key`: the line without its comment. */
export const SSH_HOST_KEY_MAX = 2048

export const SSH_DEFAULT_PORT = 22
const PORT_MAX = 65_535

// A key line of OpenSSH: the type, the base64 and, optionally, a comment. The base64 of a public key or of a certificate opens
// with the length of its type's name, so with `AAAA`. A private key does not, on its own lines or flattened into one, so it
// can never land in a column that is answered in clear.
// The comment is capped at `SSH_KEY_COMMENT_MAX` (256) characters, which the pattern spells out and a test holds to the constant.
const KEY_LINE = /^[a-z][a-z0-9-]*(?:@[a-z0-9.-]+)? AAAA[A-Za-z0-9+/]*={0,2}(?: [^\u0000-\u001f\u007f]{0,256})?$/u
const CERTIFICATE_LINE = /^[a-z0-9-]+-cert-v01@openssh\.com /u

// No control character (a second line), no `"` (it would end the quotes of an `IdentityFile`), and not read as an option.
const KEY_LOCATION = /^[^-\u0000-\u001f\u007f"][^\u0000-\u001f\u007f"]*$/u

export interface SshEndpointInput {
  readonly host: string
  readonly port?: number | null
  readonly knockSequence?: readonly KnockPort[] | null
  readonly knockCloseSequence?: readonly KnockPort[] | null
  readonly knockDelayMs?: number | null
  readonly knockOpenSeconds?: number | null
  readonly idJumpUser?: string | null
}

/** The columns of `ssh_access` besides the server, all of them: an endpoint is written whole. */
export interface SshEndpointValues {
  readonly host: string
  readonly port: number
  readonly knockSequence: string[]
  readonly knockCloseSequence: string[]
  readonly knockDelayMs: number | null
  readonly knockOpenSeconds: number | null
  readonly idJumpUser: string | null
}

export interface SshAddressInput {
  readonly label: string
  readonly host: string
  readonly port?: number | null
}

/** The columns of `ssh_address` besides the server and the place. */
export interface SshAddressValues {
  readonly label: string
  readonly host: string
  readonly port: number
}

export interface SshLoginInput {
  readonly methods: readonly SshAuthMethod[]
  readonly password?: string | null
  readonly otp?: string | null
  readonly notes?: string | null
}

/** A way of an update: with the `id` of the way it is, or without one for a new way. */
export type SshLoginUpdateInput = SshLoginInput & { readonly id?: string | null }

export interface SshUserFieldsInput {
  readonly username?: string | null
  readonly logins?: readonly SshLoginUpdateInput[] | null
  readonly shell?: string | null
  readonly password?: string | null
  readonly notes?: string | null
}

export interface SshKeyFieldsInput {
  readonly label?: string | null
  readonly publicKey?: string | null
  readonly certificate?: string | null
  readonly location?: string | null
  readonly privateKey?: string | null
  readonly passphrase?: string | null
  readonly pin?: string | null
}

export type SshKeyCreateInput = SshKeyFieldsInput & { readonly kind: SshKeyKind; readonly label: string }

export interface SshUserCreateInput {
  readonly idServer: string
  readonly username: string
  readonly logins: readonly SshLoginInput[]
  readonly keys?: readonly SshKeyCreateInput[] | null
  readonly shell?: string | null
  readonly password?: string | null
  readonly notes?: string | null
}

export interface SshUserValues {
  username?: string
  shell?: string | null
  notes?: string | null
}

export interface SshLoginValues {
  methods: string
  notes?: string | null
}

export interface SshKeyValues {
  label?: string
  publicKey?: string | null
  certificate?: string | null
  location?: string | null
}

/**
 * What an operation does with a secret: `undefined` leaves it alone, `null` removes it, a string is the new plaintext.
 * ⚠️ A plaintext: it goes to `src/modules/secret/` and nowhere else.
 */
type SecretPatch = string | null | undefined

export interface SshLoginSecrets<Value = SecretPatch> {
  readonly password: Value
  readonly otp: Value
}

export interface SshKeySecrets<Value = SecretPatch> {
  readonly privateKey: Value
  readonly passphrase: Value
  readonly pin: Value
}

export interface SshKeyCreate {
  readonly values: SshKeyValues & { readonly kind: SshKeyKind; readonly label: string }
  readonly secrets: SshKeySecrets<string | undefined>
}

/** A way to log in to write. */
export interface SshLoginWrite {
  readonly values: SshLoginValues
  readonly secrets: SshLoginSecrets
}

/** A way of an update: `id` is the user's way it rewrites, in lower case as the database answers it, or `undefined` for a new one. */
export type SshLoginUpdate = SshLoginWrite & { readonly id: string | undefined }

export interface SshUserCreate {
  readonly values: SshUserValues & { readonly username: string }
  /** The account's own password. */
  readonly password: SecretPatch
  readonly logins: readonly SshLoginWrite[]
  readonly keys: readonly SshKeyCreate[]
}

export interface SshUserUpdate {
  readonly values: SshUserValues
  /** The account's own password. */
  readonly password: SecretPatch
  /** The user's ways as they are to be, in order, or `undefined` to leave them alone. */
  readonly logins: readonly SshLoginUpdate[] | undefined
}

/** `raw` when it is a number from `lowest` to `highest`, else `BAD_USER_INPUT`; `null` when none is given. */
function readRange(raw: number | null | undefined, lowest: number, highest: number): number | null {
  if (raw === null || raw === undefined) return null

  if (raw < lowest || raw > highest) throw new AppError('BAD_USER_INPUT')

  return raw
}

/** A knock sequence as it is stored, in order: at most 16 ports. */
function readKnockSequence(raw: readonly KnockPort[] | null | undefined): string[] {
  const ports = raw ?? []

  if (ports.length > KNOCK_MAX_PORTS || !ports.every(isKnockPort)) throw new AppError('BAD_USER_INPUT')

  return ports.map(formatKnockPort)
}

/**
 * The endpoint to write. A closing sequence, a pause and an open time belong to a server that knocks. Whether the jump user can
 * be jumped through is the resolver's to ask.
 */
export function readSshEndpoint(input: SshEndpointInput): SshEndpointValues {
  const knockSequence = readKnockSequence(input.knockSequence)
  const knockCloseSequence = readKnockSequence(input.knockCloseSequence)
  const knockDelayMs = readRange(input.knockDelayMs, 0, KNOCK_MAX_DELAY_MS)
  const knockOpenSeconds = readRange(input.knockOpenSeconds, 1, KNOCK_MAX_OPEN_SECONDS)
  const knockless = knockCloseSequence.length === 0 && knockDelayMs === null && knockOpenSeconds === null

  if (knockSequence.length === 0 && !knockless) throw new AppError('BAD_USER_INPUT')

  return {
    host: readHost(input.host),
    port: readRange(input.port, 1, PORT_MAX) ?? SSH_DEFAULT_PORT,
    knockSequence,
    knockCloseSequence,
    knockDelayMs,
    knockOpenSeconds,
    idJumpUser: ifGiven(input.idJumpUser, readReferenceId) ?? null
  }
}

/** The user name, trimmed, one `isSshUsername` takes. */
function readSshUsername(raw: string | null): string {
  const username = orInvalid(raw).trim()

  if (!isSshUsername(username)) throw new AppError('BAD_USER_INPUT')

  return username
}

/** The columns of a user the input names besides the name, each validated. */
function readSshAccountValues(input: SshUserFieldsInput): SshUserValues {
  const values: SshUserValues = {}

  if (input.shell !== undefined) values.shell = readLine(input.shell, SSH_SHELL_MAX, SHELL)
  if (input.notes !== undefined) values.notes = readNotes(input.notes)

  return values
}

/** The columns of a user the input names, each validated. */
function readSshUserValues(input: SshUserFieldsInput): SshUserValues {
  const values: SshUserValues = readSshAccountValues(input)

  if (input.username !== undefined) values.username = readSshUsername(input.username)

  return values
}

/** A secret of an update: absent or `null` stays itself, a string is read by `read`. */
function readSecretPatch(raw: string | null | undefined, read: (value: string) => string = readPassword): SecretPatch {
  return raw === null ? null : ifGiven(raw, read)
}

/** An optional line: trimmed, `null` for a blank one and for a `null`, at most `max` characters and one `pattern` takes. */
function readLine(raw: string | null, max: number, pattern: RegExp): string | null {
  const text = raw === null ? null : readOptionalText(raw, max)

  return text === null ? null : orInvalid(pattern.test(text) ? text : null)
}

/** The ways to log in, in order: what `checkSshLogins` takes, so one to eight of them, no two alike. */
function readLogins<Way extends SshLoginInput>(raw: readonly Way[] | null): readonly Way[] {
  const ways = orInvalid(raw)

  if (checkSshLogins(ways.map((way) => way.methods)) !== null) throw new AppError('BAD_USER_INPUT')

  return ways
}

/** A way to log in: its methods as they are stored, and what it says of its secrets and notes. */
function readSshLogin(input: SshLoginInput): SshLoginWrite {
  const values: SshLoginValues = { methods: formatSshLogin(input.methods) }

  if (input.notes !== undefined) values.notes = readNotes(input.notes)

  return { values, secrets: { password: readSecretPatch(input.password), otp: readSecretPatch(input.otp) } }
}

/** A way of an update, with the id of the way it rewrites when it names one. */
function readSshLoginUpdate(input: SshLoginUpdateInput): SshLoginUpdate {
  return { id: ifGiven(input.id, (id) => readReferenceId(id).toLowerCase()), ...readSshLogin(input) }
}

/** The ways of an update, none of them naming the way another one names. */
function readLoginUpdates(raw: readonly SshLoginUpdateInput[] | null): SshLoginUpdate[] {
  const ways = readLogins(raw).map(readSshLoginUpdate)
  const ids = ways.flatMap((way) => way.id ?? [])

  if (new Set(ids).size !== ids.length) throw new AppError('BAD_USER_INPUT')

  return ways
}

function readCertificate(raw: string | null): string | null {
  const line = readLine(raw, SSH_PUBLIC_KEY_MAX, KEY_LINE)

  return line === null ? null : orInvalid(CERTIFICATE_LINE.test(line) ? line : null)
}

/** A private key file as OpenSSH reads it: LF line ends and a final one. A blank one is `BAD_USER_INPUT`. */
function readPrivateKey(raw: string): string {
  if (raw.trim() === '') throw new AppError('BAD_USER_INPUT')

  const text = raw.replaceAll('\r\n', '\n')

  return readPassword(text.endsWith('\n') ? text : `${text}\n`)
}

/** The columns of a key the input names, each validated. */
function readSshKeyValues(input: SshKeyFieldsInput): SshKeyValues {
  const values: SshKeyValues = {}

  if (input.label !== undefined) values.label = readRequiredText(orInvalid(input.label), SSH_KEY_LABEL_MAX)
  if (input.publicKey !== undefined) values.publicKey = readLine(input.publicKey, SSH_PUBLIC_KEY_MAX, KEY_LINE)
  if (input.certificate !== undefined) values.certificate = readCertificate(input.certificate)
  if (input.location !== undefined) values.location = readLine(input.location, SSH_KEY_LOCATION_MAX, KEY_LOCATION)

  return values
}

/** `BAD_USER_INPUT` for a certificate on a key that is not certified, and for a PIN on one that is not in a security key. */
export function checkKind(kind: SshKeyKind, values: SshKeyValues, secrets: SshKeySecrets): void {
  const certificate = typeof values.certificate === 'string' && kind !== 'certificate'
  const pin = typeof secrets.pin === 'string' && kind !== 'security_key'

  if (certificate || pin) throw new AppError('BAD_USER_INPUT')
}

export function readSshKeyCreate(input: SshKeyCreateInput): SshKeyCreate {
  const write: SshKeyCreate = {
    values: { ...readSshKeyValues(input), kind: input.kind, label: readRequiredText(input.label, SSH_KEY_LABEL_MAX) },
    secrets: {
      privateKey: ifGiven(input.privateKey, readPrivateKey),
      passphrase: ifGiven(input.passphrase, readPassword),
      pin: ifGiven(input.pin, readPassword)
    }
  }

  checkKind(input.kind, write.values, write.secrets)

  return write
}

export function readSshKeyUpdate(input: SshKeyFieldsInput): {
  readonly values: SshKeyValues
  readonly secrets: SshKeySecrets
} {
  return {
    values: readSshKeyValues(input),
    secrets: {
      privateKey: readSecretPatch(input.privateKey, readPrivateKey),
      passphrase: readSecretPatch(input.passphrase),
      pin: readSecretPatch(input.pin)
    }
  }
}

export function readSshUserCreate(input: SshUserCreateInput): SshUserCreate {
  const keys = input.keys ?? []

  if (keys.length > SSH_KEYS_PER_USER_CREATE_MAX) throw new AppError('BAD_USER_INPUT')

  return {
    values: { ...readSshAccountValues(input), username: readSshUsername(input.username) },
    password: readSecretPatch(input.password),
    logins: readLogins(input.logins).map(readSshLogin),
    keys: keys.map(readSshKeyCreate)
  }
}

export function readSshUserUpdate(input: SshUserFieldsInput): SshUserUpdate {
  return {
    values: readSshUserValues(input),
    password: readSecretPatch(input.password),
    logins: input.logins === undefined ? undefined : readLoginUpdates(input.logins)
  }
}

/** The other addresses of a server, in order: at most eight. Two with one label are the database's to refuse (`CONFLICT`). */
export function readSshAddresses(input: readonly SshAddressInput[]): SshAddressValues[] {
  if (input.length > SSH_ADDRESSES_MAX) throw new AppError('BAD_USER_INPUT')

  return input.map((address) => ({
    label: readRequiredText(address.label, SSH_ADDRESS_LABEL_MAX),
    host: readHost(address.host),
    port: readRange(address.port, 1, PORT_MAX) ?? SSH_DEFAULT_PORT
  }))
}

/** A certificate's type: `known_hosts` takes no certificate as a plain host key. */
const CERTIFICATE_TYPE = /-cert-v01@openssh\.com$/u

/**
 * The fields of a key, each four bytes of length and that many bytes (RFC 4251 §5), to the last byte. `undefined` when one does
 * not end inside the key, as in a line that a paste cut off.
 */
function keyFields(bytes: Buffer): Buffer[] | undefined {
  const fields: Buffer[] = []
  let rest = bytes

  while (rest.length > 0) {
    const end = rest.length < 4 ? Infinity : 4 + rest.readUInt32BE(0)

    if (end > rest.length) return undefined

    fields.push(rest.subarray(4, end))
    rest = rest.subarray(end)
  }

  return fields
}

/** How many fields a key of each of these types has, its name included. A key of another type has at least two. */
const KEY_FIELD_COUNTS = new Map([
  ['ssh-ed25519', 2],
  ['ssh-rsa', 3],
  ['ssh-dss', 5],
  ['ecdsa-sha2-nistp256', 3],
  ['ecdsa-sha2-nistp384', 3],
  ['ecdsa-sha2-nistp521', 3],
  ['sk-ssh-ed25519@openssh.com', 3],
  ['sk-ecdsa-sha2-nistp256@openssh.com', 4]
])

function hasFieldsOf(type: string, count: number): boolean {
  const known = KEY_FIELD_COUNTS.get(type)

  return known === undefined ? count > 1 : count === known
}

/**
 * One host key line as it is stored: the type and the base64, the comment dropped. The base64 is the key itself: whole fields,
 * the first the name of its type, as many as that type has. A line that names one type and holds another is refused, as `ssh`
 * would refuse it.
 */
export function readHostKey(raw: string): string {
  const line = orInvalid(readLine(raw, SSH_PUBLIC_KEY_MAX, KEY_LINE))
  const [type, blob] = line.split(' ') as [string, string]
  const bytes = Buffer.from(blob, 'base64')
  const fields = keyFields(bytes)
  const key = `${type} ${blob}`

  if (
    fields === undefined ||
    String(fields[0]) !== type ||
    !hasFieldsOf(type, fields.length) ||
    CERTIFICATE_TYPE.test(type) ||
    bytes.toString('base64') !== blob ||
    key.length > SSH_HOST_KEY_MAX
  ) {
    throw new AppError('BAD_USER_INPUT')
  }

  return key
}

/** The identities a user is to have, each once, lower case as the database answers ids: at most sixteen. */
export function readIdentityIds(raw: readonly string[]): string[] {
  const ids = [...new Set(raw.map((id) => readReferenceId(id).toLowerCase()))]

  if (ids.length > SSH_IDENTITIES_PER_USER_MAX) throw new AppError('BAD_USER_INPUT')

  return ids
}
