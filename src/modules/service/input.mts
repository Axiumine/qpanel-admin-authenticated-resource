import type { InvoiceFrequency } from '@thedoctorweb_agency/qpanel-common/db/schema'

import { AppError } from '../../errors/appError.mts'
import { readPaymentTermsDays, readPriceCents } from '../../input/billing.mts'
import { orInvalid, readNotes, readRequiredText } from '../../input/text.mts'

/** The longest service name. */
export const SERVICE_NAME_MAX = 100

/** The highest TCP or UDP port (`service_port_range` is 1 to 65535). */
export const PORT_MAX = 65_535

/**
 * The fields of a service as an operation receives them: every one may be absent. `name` takes no `null`; `port` and `notes` do
 * (which clear them). The three billing fields are one group (see `readServiceBilling`).
 */
export interface ServiceFieldsInput {
  readonly name?: string | null
  readonly port?: number | null
  readonly priceCents?: number | null
  readonly invoiceFrequency?: InvoiceFrequency | null
  readonly paymentTermsDays?: number | null
  readonly notes?: string | null
}

/** What `createService` receives: the schema makes `idSubdomain` and `name` required. */
export type ServiceCreateInput = ServiceFieldsInput & { readonly idSubdomain: string; readonly name: string }

/** What `updateService` receives: every field may be absent. */
export type ServiceUpdateInput = ServiceFieldsInput

/** The billing columns of a service: all set, or all `null` (`service_billing_all_or_none`). */
export interface ServiceBillingValues {
  priceCents: number | null
  invoiceFrequency: InvoiceFrequency | null
  paymentTermsDays: number | null
}

/** The columns an operation writes, validated. A column that is absent here is not written. */
export interface ServiceValues extends Partial<ServiceBillingValues> {
  name?: string
  port?: number | null
  notes?: string | null
}

/** A port: 1 to 65535. */
export function readPort(raw: number): number {
  if (raw < 1 || raw > PORT_MAX) throw new AppError('BAD_USER_INPUT')

  return raw
}

/**
 * The price, the invoice frequency and the payment terms are written **as a group**, because the table says all three are set or
 * none is (ADR-019): a price with no frequency, or a frequency with no price, says nothing a report could use. When the input
 * names none of the three, nothing is written. When it names any, an absent one counts as `null`, and the three must then be all
 * `null` (the service is not invoiced on its own) or all set and valid. So `priceCents` alone, or a price with a `null` frequency,
 * is `BAD_USER_INPUT`, and so is a bad value of any of them.
 */
export function readServiceBilling(input: ServiceFieldsInput): ServiceBillingValues | undefined {
  if (input.priceCents === undefined && input.invoiceFrequency === undefined && input.paymentTermsDays === undefined)
    return undefined

  const price = input.priceCents ?? null
  const frequency = input.invoiceFrequency ?? null
  const terms = input.paymentTermsDays ?? null

  if (price === null && frequency === null && terms === null) {
    return { priceCents: null, invoiceFrequency: null, paymentTermsDays: null }
  }

  return {
    priceCents: readPriceCents(price),
    invoiceFrequency: orInvalid(frequency),
    paymentTermsDays: readPaymentTermsDays(terms)
  }
}

/** The name, trimmed, 1 to 100 characters. A `null` (an update that names the field and gives no value) is as blank as `''`. */
export function readServiceName(raw: string | null): string {
  return readRequiredText(orInvalid(raw), SERVICE_NAME_MAX)
}

/**
 * The columns the input names besides the name, each validated: the port 1 to 65535 or `null`, the billing group, the notes
 * trimmed with a blank as `null`. A field the input does not name is not in the answer, so it is not written.
 */
export function readServiceFields(input: ServiceFieldsInput): ServiceValues {
  const values: ServiceValues = { ...readServiceBilling(input) }

  if (input.port !== undefined) values.port = input.port === null ? null : readPort(input.port)
  if (input.notes !== undefined) values.notes = readNotes(input.notes)

  return values
}

/** The row `createService` inserts (without its subdomain). */
export function readServiceCreate(input: ServiceFieldsInput & { readonly name: string }): ServiceValues & { name: string } {
  return { ...readServiceFields(input), name: readServiceName(input.name) }
}

/** The columns `updateService` sets: only what the input names. */
export function readServiceUpdate(input: ServiceUpdateInput): ServiceValues {
  return { ...readServiceFields(input), ...(input.name === undefined ? {} : { name: readServiceName(input.name) }) }
}
