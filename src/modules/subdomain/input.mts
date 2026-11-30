import type { Environment } from '@thedoctorweb_agency/qpanel-common/db/schema'

import { AppError } from '../../errors/appError.mts'
import { normalizeSubdomainLabel } from '../../input/dns.mts'
import { readReferenceId } from '../../input/id.mts'
import { orInvalid, readNotes, readRequiredText } from '../../input/text.mts'
import type { AppDatabaseUserInput } from '../appDatabase/userResolvers.mts'
import { type DbAccountValues, type DbAccountWrite, readCredentialCreate } from '../dbAccount/input.mts'
import { readServiceCreate, type ServiceFieldsInput, type ServiceValues } from '../service/input.mts'

/** What a person may type as a label: far more than any real one, so a longer text is refused before it is parsed. */
const LABEL_INPUT_MAX = 512

/** The fields of a subdomain as an operation receives them: every one may be absent. `label` takes no `null`; `environment` and `notes` do. */
export interface SubdomainFieldsInput {
  readonly label?: string | null
  readonly environment?: Environment | null
  readonly notes?: string | null
}

/** The most entries each list of a new subdomain takes. */
export const SUBDOMAIN_LIST_MAX = 50

/** A service made with its subdomain: the fields of `createService` but the subdomain. */
export type NewServiceInput = ServiceFieldsInput & { readonly name: string }

/** A database made for a new user: the fields of `createAppDatabase`. */
export interface NewDatabaseInput {
  readonly idDbInstance: string
  readonly name: string
}

/** A user made with its subdomain, in a database that exists (`idAppDatabase`) or in a new one (`newDatabase`): exactly one of the two. */
export type NewDatabaseUserInput = Omit<AppDatabaseUserInput, 'idAppDatabase'> & {
  readonly idAppDatabase?: string | null
  readonly newDatabase?: NewDatabaseInput | null
}

/** What a new subdomain can be given with it. An absent or `null` list is an empty one. */
export interface SubdomainContentsInput {
  readonly services?: readonly NewServiceInput[] | null
  readonly idAppDatabaseUsers?: readonly string[] | null
  readonly newDatabaseUsers?: readonly NewDatabaseUserInput[] | null
}

/** What `createSubdomain` receives: the schema makes `idDomain` and `label` required. */
export type SubdomainCreateInput = SubdomainFieldsInput &
  SubdomainContentsInput & { readonly idDomain: string; readonly label: string }

/** Where the database of a new user is: one that exists, or one to make. */
export type DatabaseTarget = { readonly idAppDatabase: string } | { readonly newDatabase: NewDatabaseInput }

/** A new user, validated as far as it can be without its instance's engine. ⚠️ `write` holds a plaintext password. */
export interface NewUser {
  readonly target: DatabaseTarget
  readonly write: DbAccountWrite<DbAccountValues & { username: string }, string | undefined>
}

/** What `createSubdomain` makes besides the subdomain, validated as far as it can be without the database. */
export interface SubdomainContents {
  readonly services: readonly (ServiceValues & { name: string })[]
  /** Existing users to link, each one once. */
  readonly idAppDatabaseUsers: readonly string[]
  readonly newUsers: readonly NewUser[]
}

/** What `updateSubdomain` receives: every field may be absent. A subdomain does not move to another domain. */
export type SubdomainUpdateInput = SubdomainFieldsInput

/** The columns an operation writes, validated. A column that is absent here is not written. */
export interface SubdomainValues {
  label?: string
  environment?: Environment | null
  notes?: string | null
}

/**
 * The label in its A-label form, for the domain it is under: one or more labels joined by dots, each valid, and an FQDN of at
 * most 253 characters once the domain's name follows. `BAD_USER_INPUT` otherwise. A `null` is as blank as `''`.
 */
export function readSubdomainLabel(raw: string | null, domainName: string): string {
  return orInvalid(normalizeSubdomainLabel(readRequiredText(orInvalid(raw), LABEL_INPUT_MAX), domainName))
}

/**
 * The columns the input names besides the label, each validated. `environment: null` clears the environment (the subdomain belongs
 * to none) and a blank `notes` clears the notes. A field the input does not name is not in the answer, so it is not written.
 */
export function readSubdomainFields(input: SubdomainFieldsInput): SubdomainValues {
  const values: SubdomainValues = {}

  if (input.environment !== undefined) values.environment = input.environment
  if (input.notes !== undefined) values.notes = readNotes(input.notes)

  return values
}

/** The row `createSubdomain` inserts (without its domain). */
export function readSubdomainCreate(
  input: SubdomainFieldsInput & { readonly label: string },
  domainName: string
): SubdomainValues & { label: string } {
  return { ...readSubdomainFields(input), label: readSubdomainLabel(input.label, domainName) }
}

/** The columns `updateSubdomain` sets: only what the input names. */
export function readSubdomainUpdate(input: SubdomainUpdateInput, domainName: string): SubdomainValues {
  return {
    ...readSubdomainFields(input),
    ...(input.label === undefined ? {} : { label: readSubdomainLabel(input.label, domainName) })
  }
}

/** A list of a new subdomain: empty when absent or `null`, `BAD_USER_INPUT` over `SUBDOMAIN_LIST_MAX` entries. */
function readList<Entry>(raw: readonly Entry[] | null | undefined): readonly Entry[] {
  const list = raw ?? []

  if (list.length > SUBDOMAIN_LIST_MAX) throw new AppError('BAD_USER_INPUT')

  return list
}

/** The database a new user names: `idAppDatabase` or `newDatabase`, and `BAD_USER_INPUT` for both or neither. */
function readTarget(input: NewDatabaseUserInput): DatabaseTarget {
  const existing = input.idAppDatabase ?? null
  const made = input.newDatabase ?? null

  if (existing !== null) {
    if (made !== null) throw new AppError('BAD_USER_INPUT')

    return { idAppDatabase: readReferenceId(existing) }
  }

  if (made === null) throw new AppError('BAD_USER_INPUT')

  return { newDatabase: { idDbInstance: readReferenceId(made.idDbInstance), name: made.name } }
}

/**
 * The services, the users to link and the users to make, each validated with the rules of its own operation. A user id named twice
 * (in any case) is linked once. What depends on the database (that an id names something, what an engine accepts as a database name
 * or a host pattern) is checked as it is written.
 */
export function readSubdomainContents(input: SubdomainContentsInput): SubdomainContents {
  const idAppDatabaseUsers = readList(input.idAppDatabaseUsers).map((id) => readReferenceId(id).toLowerCase())

  return {
    services: readList(input.services).map((service) => readServiceCreate(service)),
    idAppDatabaseUsers: [...new Set(idAppDatabaseUsers)],
    newUsers: readList(input.newDatabaseUsers).map((user) => ({ target: readTarget(user), write: readCredentialCreate(user) }))
  }
}
