import type { ServiceCredentialKind } from '@axiumine/qpanel-common/db/schema'

import { AppError } from '../../errors/appError.mts'
import { orInvalid, readNotes, readOptionalText, readRequiredText } from '../../input/text.mts'
import { readPassword } from '../secret/plaintext.mts'

export const CREDENTIAL_LABEL_MAX = 100
export const CREDENTIAL_URL_MAX = 2048
export const CREDENTIAL_USERNAME_MAX = 128

// The shape of `service_credential_url`: one of the five schemes and an authority with no `@`, so with no user and no password.
// No white space, and no backslash before the path, which a URL parser would read as a slash.
const CREDENTIAL_URL = /^(?:https?|ftps?|sftp):\/\/[^/?#@\\\s]+(?:[/?#]\S*)?$/iu

/** The fields of a credential as an operation receives them: every one may be absent. `url`, `username` and `notes` take `null`. */
export interface ServiceCredentialFieldsInput {
  readonly kind?: ServiceCredentialKind | null
  readonly label?: string | null
  readonly url?: string | null
  readonly username?: string | null
  readonly secret?: string | null
  readonly notes?: string | null
}

/** What `createServiceCredential` receives: the schema makes `kind`, `label` and `secret` required. */
export type ServiceCredentialCreateInput = ServiceCredentialFieldsInput & {
  readonly kind: ServiceCredentialKind
  readonly label: string
  readonly secret: string
}

/** The columns an operation writes, validated. A column that is absent here is not written. */
export interface ServiceCredentialValues {
  kind?: ServiceCredentialKind
  label?: string
  url?: string | null
  username?: string | null
  notes?: string | null
}

/** An address as typed (trimmed), or `null` when blank: it must parse and hold no user name and no password. */
export function readCredentialUrl(raw: string): string | null {
  const text = readOptionalText(raw, CREDENTIAL_URL_MAX)

  if (text === null) return null

  if (!CREDENTIAL_URL.test(text) || !URL.canParse(text)) throw new AppError('BAD_USER_INPUT')

  return text
}

/** The columns the input names, each validated. `kind` and `label` take no `null`. */
function readValues(input: ServiceCredentialFieldsInput): ServiceCredentialValues {
  const values: ServiceCredentialValues = {}

  if (input.kind !== undefined) values.kind = orInvalid(input.kind)
  if (input.label !== undefined) values.label = readRequiredText(orInvalid(input.label), CREDENTIAL_LABEL_MAX)
  if (input.url !== undefined) values.url = input.url === null ? null : readCredentialUrl(input.url)
  if (input.username !== undefined) {
    values.username = input.username === null ? null : readOptionalText(input.username, CREDENTIAL_USERNAME_MAX)
  }
  if (input.notes !== undefined) values.notes = readNotes(input.notes)

  return values
}

/** ⚠️ `secret` is a plaintext: it goes to `src/modules/secret/` and nowhere else. */
export function readServiceCredentialCreate(input: ServiceCredentialCreateInput): {
  readonly values: ServiceCredentialValues & { kind: ServiceCredentialKind; label: string }
  readonly secret: string
} {
  return {
    values: { ...readValues(input), kind: input.kind, label: readRequiredText(input.label, CREDENTIAL_LABEL_MAX) },
    secret: readPassword(input.secret)
  }
}

/** A secret left out stays; a credential always has one, so `null` is `BAD_USER_INPUT`. */
export function readServiceCredentialUpdate(input: ServiceCredentialFieldsInput): {
  readonly values: ServiceCredentialValues
  readonly secret: string | undefined
} {
  return {
    values: readValues(input),
    secret: input.secret === undefined ? undefined : readPassword(orInvalid(input.secret))
  }
}
