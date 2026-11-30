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
} from '@thedoctorweb_agency/qpanel-common/catalogues/ssh'
import type { SshKeyKind } from '@thedoctorweb_agency/qpanel-common/db/schema'

import { AppError } from '../../errors/appError.mts'
import { readReferenceId } from '../../input/id.mts'
import { ifGiven, orInvalid, readNotes, readOptionalText, readRequiredText } from '../../input/text.mts'
import { readHost } from '../dbInstance/input.mts'
import { readPassword } from '../secret/plaintext.mts'

/** The caps of SSH access. The columns are unbounded; these are the limits of this service, and the SPA's. */
export const SSH_KEY_LABEL_MAX = 100
export const SSH_KEY_LOCATION_MAX = 512
export const SSH_PUBLIC_KEY_MAX = 16_384
export const SSH_KEYS_PER_USER_CREATE_MAX = 16

export const SSH_DEFAULT_PORT = 22
const PORT_MAX = 65_535

// A key line of OpenSSH: the type, the base64 and, optionally, a comment. The base64 of a public key or of a certificate opens
// with the length of its type's name, so with `AAAA`. A private key does not, on its own lines or flattened into one, so it
// can never land in a column that is answered in clear.
const KEY_LINE = /^[a-z][a-z0-9-]*(?:@[a-z0-9.-]+)? AAAA[A-Za-z0-9+/]*={0,2}(?: [^\u0000-\u001f\u007f]*)?$/u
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

export interface SshUserFieldsInput {
  readonly username?: string | null
  readonly logins?: readonly (readonly SshAuthMethod[])[] | null
  readonly password?: string | null
  readonly otp?: string | null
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

export type SshUserCreateInput = SshUserFieldsInput & {
  readonly idServer: string
  readonly username: string
  readonly logins: readonly (readonly SshAuthMethod[])[]
  readonly keys?: readonly SshKeyCreateInput[] | null
}

export interface SshUserValues {
  username?: string
  logins?: string[]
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

export interface SshUserSecrets<Value = SecretPatch> {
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

export interface SshUserCreate {
  readonly values: SshUserValues & { readonly username: string; readonly logins: string[] }
  readonly secrets: SshUserSecrets<string | undefined>
  readonly keys: readonly SshKeyCreate[]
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

/** The ways to log in as they are stored, in order: what `checkSshLogins` takes. */
function readLogins(raw: readonly (readonly SshAuthMethod[])[] | null): string[] {
  const logins = orInvalid(raw)

  if (checkSshLogins(logins) !== null) throw new AppError('BAD_USER_INPUT')

  return logins.map(formatSshLogin)
}

/** The columns of a user the input names, each validated. */
function readSshUserValues(input: SshUserFieldsInput): SshUserValues {
  const values: SshUserValues = {}

  if (input.username !== undefined) values.username = readSshUsername(input.username)
  if (input.logins !== undefined) values.logins = readLogins(input.logins)
  if (input.notes !== undefined) values.notes = readNotes(input.notes)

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
    values: { ...readSshUserValues(input), username: readSshUsername(input.username), logins: readLogins(input.logins) },
    secrets: { password: ifGiven(input.password, readPassword), otp: ifGiven(input.otp, readPassword) },
    keys: keys.map(readSshKeyCreate)
  }
}

export function readSshUserUpdate(input: SshUserFieldsInput): {
  readonly values: SshUserValues
  readonly secrets: SshUserSecrets
} {
  return {
    values: readSshUserValues(input),
    secrets: { password: readSecretPatch(input.password), otp: readSecretPatch(input.otp) }
  }
}
