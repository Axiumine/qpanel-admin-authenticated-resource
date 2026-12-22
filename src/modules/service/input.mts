import { isRepositoryUrl, isServiceUrl, isServiceVersion } from '@axiumine/qpanel-common/catalogues/service'
import type { InvoiceFrequency } from '@axiumine/qpanel-common/db/schema'

import { AppError } from '../../errors/appError.mts'
import { readPaymentTermsDays, readPriceCents } from '../../input/billing.mts'
import { normalizeAddress } from '../../input/dns.mts'
import { readReferenceId } from '../../input/id.mts'
import { orInvalid, readNotes, readOptionalText, readRequiredText } from '../../input/text.mts'

/** The longest service name. */
export const SERVICE_NAME_MAX = 100

/** The highest TCP or UDP port (`service_port_range` is 1 to 65535). */
export const PORT_MAX = 65_535

/** The longest text of an address: an IPv6 address with its last four bytes written as IPv4. */
export const SERVICE_HOST_MAX = 45

/**
 * The fields of a service as an operation receives them: every one may be absent. `name` takes no `null`; `port`, `idServer`,
 * `host`, `url`, `version`, `repositoryUrl` and `notes` do (which clear them). The three billing fields are one group (see `readServiceBilling`).
 */
export interface ServiceFieldsInput {
  readonly name?: string | null
  readonly port?: number | null
  readonly idServer?: string | null
  readonly host?: string | null
  readonly url?: string | null
  readonly version?: string | null
  readonly repositoryUrl?: string | null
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
  idServer?: string | null
  host?: string | null
  url?: string | null
  version?: string | null
  repositoryUrl?: string | null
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

/** The address a service listens on, trimmed: `localhost`, IPv4 or IPv6 in canonical form, `null` for a blank one. */
export function readServiceHost(raw: string): string | null {
  const text = readOptionalText(raw, SERVICE_HOST_MAX)

  return text === null ? null : orInvalid(normalizeAddress(text))
}

/**
 * The address, the version or the repository of the software a service runs, trimmed, `null` for a blank one. What is not blank
 * is what `accepts` takes (qpanel-common's rules, the length included); a URL with a password in it is one it does not.
 */
export function readSoftwareValue(raw: string, accepts: (value: string) => boolean): string | null {
  const text = raw.trim()

  if (text === '') return null

  if (!accepts(text)) throw new AppError('BAD_USER_INPUT')

  return text
}

/**
 * The columns the input names besides the name, each validated: the port 1 to 65535 or `null`, the server's id (whether it names a
 * server is the resolver's question) or `null`, the host, the billing group, the notes trimmed with a blank as `null`. A host that
 * comes with a `null` server is `BAD_USER_INPUT`; one that comes with no server named is checked against the service's row by the
 * database (`service_host_needs_server`); the URL, the version and the repository (`readSoftwareValue`). A field the input does not name is not in the answer, so it is not written.
 */
export function readServiceFields(input: ServiceFieldsInput): ServiceValues {
  const values: ServiceValues = { ...readServiceBilling(input) }

  if (input.port !== undefined) values.port = input.port === null ? null : readPort(input.port)
  if (input.idServer !== undefined) values.idServer = input.idServer === null ? null : readReferenceId(input.idServer)
  if (input.host !== undefined) values.host = input.host === null ? null : readServiceHost(input.host)
  if (input.url !== undefined) values.url = input.url === null ? null : readSoftwareValue(input.url, isServiceUrl)
  if (input.version !== undefined)
    values.version = input.version === null ? null : readSoftwareValue(input.version, isServiceVersion)
  if (input.repositoryUrl !== undefined)
    values.repositoryUrl = input.repositoryUrl === null ? null : readSoftwareValue(input.repositoryUrl, isRepositoryUrl)
  if (input.notes !== undefined) values.notes = readNotes(input.notes)

  if (values.idServer === null && typeof values.host === 'string') throw new AppError('BAD_USER_INPUT')

  return values
}

/** The row `createService` inserts (without its subdomain). A new service takes a host only with a server. */
export function readServiceCreate(input: ServiceFieldsInput & { readonly name: string }): ServiceValues & { name: string } {
  const values = readServiceFields(input)

  if (typeof values.host === 'string' && values.idServer === undefined) throw new AppError('BAD_USER_INPUT')

  return { ...values, name: readServiceName(input.name) }
}

/** The columns `updateService` sets: only what the input names. */
export function readServiceUpdate(input: ServiceUpdateInput): ServiceValues {
  return { ...readServiceFields(input), ...(input.name === undefined ? {} : { name: readServiceName(input.name) }) }
}
