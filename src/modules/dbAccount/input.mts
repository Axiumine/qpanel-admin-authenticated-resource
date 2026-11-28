import type { DbEngine } from '@thedoctorweb_agency/qpanel-common/db/schema'

import { AppError } from '../../errors/appError.mts'
import { ifGiven, orInvalid, readNotes, readOptionalText, readRequiredText } from '../../input/text.mts'
import { readPassword } from '../secret/plaintext.mts'

/** The caps of the account's texts. The columns are unbounded `text`; these are the limits of this service, and the SPA's. */
export const DB_ACCOUNT_USERNAME_MAX = 128
export const DB_ACCOUNT_AUTH_DATABASE_MAX = 64
export const DB_ACCOUNT_HOST_PATTERN_MAX = 255
/** A Redis ACL rule is the longest role there is: a sentence of selectors. */
export const DB_ACCOUNT_ROLE_MAX = 500
export const DB_ACCOUNT_ROLES_MAX = 100

/** MySQL's host part when none is named: any host. */
export const DEFAULT_HOST_PATTERN = '%'

/**
 * What MySQL's host part is made of: letters, digits, dots, hyphens, underscores, colons (IPv6), slashes (a netmask) and `%`. A
 * host pattern is written into create scripts, so anything else (a quote, a space, a semicolon) is refused here as well as escaped there.
 */
const HOST_PATTERN = /^[A-Za-z0-9._:%/-]+$/u

/**
 * The fields of an account as an operation receives them: every one may be absent. `username` and `roles` take no `null` (their
 * columns require a value); `authDatabase`, `hostPattern` and `notes` do. `password` is **write-only**: absent leaves the stored
 * password alone, `null` removes it, a string stores it (encrypted, by the caller).
 */
export interface DbAccountFieldsInput {
  readonly username?: string | null
  readonly authDatabase?: string | null
  readonly hostPattern?: string | null
  readonly roles?: readonly string[] | null
  readonly password?: string | null
  readonly notes?: string | null
}

/** What `createDbAccount` receives: the schema makes the instance and the username required. */
export type DbAccountCreateInput = DbAccountFieldsInput & { readonly idDbInstance: string; readonly username: string }

/** What `updateDbAccount` receives: every field may be absent. An account stays on its instance. */
export type DbAccountUpdateInput = DbAccountFieldsInput

/** The columns an operation writes (the password is apart), validated. A column that is absent here is not written. */
export interface DbAccountValues {
  username?: string
  authDatabase?: string | null
  hostPattern?: string | null
  roles?: string[]
  notes?: string | null
}

/**
 * What an operation writes: the columns, and what to do with the password: `undefined` leaves it alone, `null` removes it, a string
 * is the new plaintext. ⚠️ A plaintext password: it goes to `src/modules/secret/` and nowhere else.
 */
export interface DbAccountWrite<Values extends DbAccountValues, Password = string | null | undefined> {
  readonly values: Values
  readonly password: Password
}

/** The username, trimmed, 1 to 128 characters. A `null` (an update that names the field and gives no value) is as blank as `''`. */
export function readUsername(raw: string | null): string {
  return readRequiredText(raw ?? '', DB_ACCOUNT_USERNAME_MAX)
}

/** An optional text: trimmed, `null` for a blank one and for a `null`, `BAD_USER_INPUT` for one over `max` characters. */
function readOptional(raw: string | null, max: number): string | null {
  return raw === null ? null : readOptionalText(raw, max)
}

/** MySQL's host part: trimmed, made of the characters above, at most 255; `null` for a blank one. */
function readHostPattern(raw: string | null): string | null {
  const text = readOptional(raw, DB_ACCOUNT_HOST_PATTERN_MAX)

  return text === null ? null : orInvalid(HOST_PATTERN.test(text) ? text : null)
}

/**
 * The roles, in the order they came: at most 100 entries, each trimmed, 1 to 500 characters. Whether an entry is one the engine's
 * catalogue knows is not asked (a free entry is allowed: `knownRoles` and `unknownRoles` tell the SPA which to warn about).
 */
export function readRoles(raw: readonly string[]): string[] {
  if (raw.length > DB_ACCOUNT_ROLES_MAX) throw new AppError('BAD_USER_INPUT')

  return raw.map((role) => readRequiredText(role, DB_ACCOUNT_ROLE_MAX))
}

/**
 * The columns the input names besides the username, each validated. `roles` takes no `null`. A field the input does not name is not in
 * the answer, so it is not written. The rules that depend on the instance's engine are `applyEngineRules`'.
 */
function readDbAccountFields(input: DbAccountFieldsInput): DbAccountValues {
  const values: DbAccountValues = {}

  if (input.authDatabase !== undefined) values.authDatabase = readOptional(input.authDatabase, DB_ACCOUNT_AUTH_DATABASE_MAX)
  if (input.hostPattern !== undefined) values.hostPattern = readHostPattern(input.hostPattern)
  if (input.roles !== undefined) values.roles = readRoles(orInvalid(input.roles))
  if (input.notes !== undefined) values.notes = readNotes(input.notes)

  return values
}

/**
 * The row to insert and its password, for a management account or an application database user (who have the same fields but the
 * `authDatabase`, which the second input does not have). A `null` password is none, as an absent one is.
 */
export function readCredentialCreate(
  input: DbAccountFieldsInput & { readonly username: string }
): DbAccountWrite<DbAccountValues & { username: string }, string | undefined> {
  return {
    values: { ...readDbAccountFields(input), username: readUsername(input.username) },
    password: ifGiven(input.password, readPassword)
  }
}

/** The columns an update sets and what it does with the password: only what the input names. */
export function readCredentialUpdate(input: DbAccountUpdateInput): DbAccountWrite<DbAccountValues> {
  return {
    values: {
      ...readDbAccountFields(input),
      ...(input.username === undefined ? {} : { username: readUsername(input.username) })
    },
    password: input.password === null ? null : ifGiven(input.password, readPassword)
  }
}

/**
 * The rules that depend on the engine of the account's instance: `authDatabase` is MongoDB's (`authSource`) and must be `null` for any
 * other engine; `hostPattern` is MySQL's and must be `null` for any other. On a MySQL account a blank or `null` host pattern is `%`,
 * and so is an absent one on a create (the table's own default would also fill it in for the other engines, which is why a create of
 * theirs writes `null` explicitly). `BAD_USER_INPUT` for a field the engine does not have.
 */
export function applyEngineRules<Values extends DbAccountValues>(engine: DbEngine, values: Values, creating: boolean): Values {
  const { authDatabase, hostPattern } = values

  if (engine !== 'mongodb' && authDatabase !== undefined && authDatabase !== null) throw new AppError('BAD_USER_INPUT')

  if (engine === 'mysql') {
    return hostPattern === null || (hostPattern === undefined && creating)
      ? { ...values, hostPattern: DEFAULT_HOST_PATTERN }
      : values
  }

  if (hostPattern !== undefined && hostPattern !== null) throw new AppError('BAD_USER_INPUT')

  return creating ? { ...values, hostPattern: null } : values
}
