import type { Environment } from '@thedoctorweb_agency/qpanel-common/db/schema'

import { normalizeSubdomainLabel } from '../../input/dns.mts'
import { orInvalid, readNotes, readRequiredText } from '../../input/text.mts'

/** What a person may type as a label: far more than any real one, so a longer text is refused before it is parsed. */
const LABEL_INPUT_MAX = 512

/** The fields of a subdomain as an operation receives them: every one may be absent. `label` takes no `null`; `environment` and `notes` do. */
export interface SubdomainFieldsInput {
  readonly label?: string | null
  readonly environment?: Environment | null
  readonly notes?: string | null
}

/** What `createSubdomain` receives: the schema makes `idDomain` and `label` required. */
export type SubdomainCreateInput = SubdomainFieldsInput & { readonly idDomain: string; readonly label: string }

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
