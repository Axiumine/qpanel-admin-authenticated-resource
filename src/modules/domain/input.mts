import type { InvoiceFrequency } from '@axiumine/qpanel-common/db/schema'

import { readPaymentTermsDays, readPriceCents } from '../../input/billing.mts'
import { readCalendarDate } from '../../input/date.mts'
import { normalizeDomainName } from '../../input/dns.mts'
import { readReferenceId } from '../../input/id.mts'
import { orInvalid, readNotes, readRequiredText } from '../../input/text.mts'

/** What a person may type as a name or a date: far more than any real value, so a longer text is refused before it is parsed. */
const NAME_INPUT_MAX = 512
const DATE_INPUT_MAX = 32

/**
 * The fields of a domain as an operation receives them. Every one may be absent (an update leaves the column alone) and none of
 * the NOT NULL columns takes `null`: that is `BAD_USER_INPUT`, as a blank name is. `notes` is the one nullable column.
 */
export interface DomainFieldsInput {
  readonly name?: string | null
  readonly idRegistrar?: string | null
  readonly idClient?: string | null
  readonly expiresOn?: string | null
  readonly priceCents?: number | null
  readonly invoiceFrequency?: InvoiceFrequency | null
  readonly paymentTermsDays?: number | null
  readonly autoRenew?: boolean | null
  readonly notes?: string | null
}

/** What `createDomain` receives: the schema makes the five columns with no default required. */
export type DomainCreateInput = DomainFieldsInput & {
  readonly name: string
  readonly idRegistrar: string
  readonly idClient: string
  readonly expiresOn: string
  readonly priceCents: number
}

/** What `updateDomain` receives: every field may be absent. */
export type DomainUpdateInput = DomainFieldsInput

/** The columns an operation writes, validated. A column that is absent here is not written. */
export interface DomainValues {
  name?: string
  idRegistrar?: string
  idClient?: string
  expiresOn?: string
  priceCents?: number
  invoiceFrequency?: InvoiceFrequency
  paymentTermsDays?: number
  autoRenew?: boolean
  notes?: string | null
}

/** The columns `createDomain` inserts: the five required ones are always there. */
export type DomainInsertValues = DomainValues &
  Required<Pick<DomainValues, 'name' | 'idRegistrar' | 'idClient' | 'expiresOn' | 'priceCents'>>

/** The A-label name of what was typed (`müller.de` or `xn--mller-kva.de`), or `BAD_USER_INPUT`. */
export function readDomainName(raw: string | null): string {
  return orInvalid(normalizeDomainName(readRequiredText(orInvalid(raw), NAME_INPUT_MAX)))
}

/** The date as `YYYY-MM-DD`, a real calendar date, or `BAD_USER_INPUT`. */
export function readExpiresOn(raw: string | null): string {
  return orInvalid(readCalendarDate(readRequiredText(orInvalid(raw), DATE_INPUT_MAX)))
}

/**
 * The columns the input names, each validated: a name in A-label form, ids that are UUIDs (that the rows exist is the resolver's
 * to check), a calendar date, a price of at least 0, payment terms of 0 to 365 days, notes trimmed and blank as `null`. A field the
 * input does not name is not in the answer, so it is not written.
 */
export function readDomainFields(input: DomainFieldsInput): DomainValues {
  const values: DomainValues = {}

  if (input.name !== undefined) values.name = readDomainName(input.name)
  if (input.idRegistrar !== undefined) values.idRegistrar = readReferenceId(orInvalid(input.idRegistrar))
  if (input.idClient !== undefined) values.idClient = readReferenceId(orInvalid(input.idClient))
  if (input.expiresOn !== undefined) values.expiresOn = readExpiresOn(input.expiresOn)
  if (input.priceCents !== undefined) values.priceCents = readPriceCents(input.priceCents)
  if (input.invoiceFrequency !== undefined) values.invoiceFrequency = orInvalid(input.invoiceFrequency)
  if (input.paymentTermsDays !== undefined) values.paymentTermsDays = readPaymentTermsDays(input.paymentTermsDays)
  if (input.autoRenew !== undefined) values.autoRenew = orInvalid(input.autoRenew)
  if (input.notes !== undefined) values.notes = readNotes(input.notes)

  return values
}

/** The row `createDomain` inserts. */
export function readDomainCreate(input: DomainCreateInput): DomainInsertValues {
  return readDomainFields(input) as DomainInsertValues
}

/** The fields of a LAN website as an operation receives them: a name, the client it may belong to and notes. */
export interface LanDomainFieldsInput {
  readonly name?: string | null
  readonly idClient?: string | null
  readonly notes?: string | null
}

/** What `createLanDomain` receives: the schema makes the name required. */
export type LanDomainCreateInput = LanDomainFieldsInput & { readonly name: string }

/** The columns a LAN website's operation writes, validated. A column that is absent here is not written. */
export interface LanDomainValues {
  name?: string
  idClient?: string | null
  notes?: string | null
}

/** The columns the input names, each validated with the rules of a domain's. `idClient: null` is no client. */
export function readLanDomainFields(input: LanDomainFieldsInput): LanDomainValues {
  const values: LanDomainValues = {}

  if (input.name !== undefined) values.name = readDomainName(input.name)
  if (input.idClient !== undefined) values.idClient = input.idClient === null ? null : readReferenceId(input.idClient)
  if (input.notes !== undefined) values.notes = readNotes(input.notes)

  return values
}

/** The columns `createLanDomain` inserts from what was typed: the name is always there. */
export function readLanDomainCreate(input: LanDomainCreateInput): LanDomainValues & { name: string } {
  return readLanDomainFields(input) as LanDomainValues & { name: string }
}
