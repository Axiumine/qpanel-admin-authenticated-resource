import { readRequiredText } from '../../input/text.mts'
import { CLIENT_FIELD_NAMES, CLIENT_FIELDS, type ClientFieldName, LEGAL_NAME_MAX } from './fields.mts'

/** The optional text fields of a client as an operation receives them: absent (not written), `null` or text. */
export type ClientFieldsInput = { readonly [Name in ClientFieldName]?: string | null }

/** What `createClient` receives: the schema makes `legalName` required. */
export type ClientCreateInput = ClientFieldsInput & { readonly legalName: string }

/** What `updateClient` receives: every field may be absent, which leaves the column alone. */
export type ClientUpdateInput = ClientFieldsInput & { readonly legalName?: string | null }

/** The optional columns an operation writes, validated. A column that is absent here is not written. */
export type ClientFieldValues = { [Name in ClientFieldName]?: string | null }

/** The legal name, trimmed, 1 to 200 characters. A `null` (an update that names the field and gives no value) is as blank as `''`. */
export function readLegalName(raw: string | null): string {
  return readRequiredText(raw ?? '', LEGAL_NAME_MAX)
}

/**
 * The optional text columns the input names, each through its reader (`CLIENT_FIELDS`): trimmed, a blank one or a `null` becomes
 * `null`, a malformed one is `BAD_USER_INPUT`. A field the input does not name is not in the answer: it is not written.
 */
export function readClientFields(input: ClientFieldsInput): ClientFieldValues {
  const values: ClientFieldValues = {}

  for (const name of CLIENT_FIELD_NAMES) {
    const raw = input[name]

    if (raw !== undefined) values[name] = raw === null ? null : CLIENT_FIELDS[name](raw)
  }

  return values
}

/** The row `createClient` inserts. */
export function readClientCreate(input: ClientCreateInput): ClientFieldValues & { legalName: string } {
  return { ...readClientFields(input), legalName: readLegalName(input.legalName) }
}

/** The columns `updateClient` sets: only what the input names. */
export function readClientUpdate(input: ClientUpdateInput): ClientFieldValues & { legalName?: string } {
  return { ...readClientFields(input), ...(input.legalName === undefined ? {} : { legalName: readLegalName(input.legalName) }) }
}
