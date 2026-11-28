import { EMAIL_MAX_LENGTH, normalizeEmail } from '@thedoctorweb_agency/qpanel-common/auth/credentials'

import { normalizeIban } from '../../input/iban.mts'
import { orInvalid, readOptionalText } from '../../input/text.mts'

/** How one optional text field of a client is read: the trimmed value, `null` for a blank one, `BAD_USER_INPUT` for a bad one. */
type FieldReader = (raw: string) => string | null

const text =
  (max: number): FieldReader =>
  (raw) =>
    readOptionalText(raw, max)

/** An address in the `admin` table's normal form (trimmed, lower case, one `@`, a dot in the domain). */
const email: FieldReader = (raw) => {
  const address = readOptionalText(raw, EMAIL_MAX_LENGTH)

  return address === null ? null : orInvalid(normalizeEmail(address))
}

/**
 * ISO 3166-1 alpha-2: two letters, stored in upper case. Whether the code is assigned is not checked. The pattern alone says how
 * long it is, so the cap in front of it is only the general one.
 */
const COUNTRY_CODE = /^[A-Za-z]{2}$/u
const COUNTRY_CODE_INPUT_MAX = 16
const countryCode: FieldReader = (raw) => {
  const code = readOptionalText(raw, COUNTRY_CODE_INPUT_MAX)

  return code === null ? null : orInvalid(COUNTRY_CODE.test(code) ? code.toUpperCase() : null)
}

/** An IBAN as typed in groups or not: stored without spaces, in upper case, once the mod-97 check passes. */
const IBAN_INPUT_MAX = 64
const iban: FieldReader = (raw) => {
  const value = readOptionalText(raw, IBAN_INPUT_MAX)

  return value === null ? null : orInvalid(normalizeIban(value))
}

/** The longest legal name. */
export const LEGAL_NAME_MAX = 200

/**
 * Every optional text column of `client`, with the reader that validates it, and so the one list the SQL, the schema's inputs and
 * the tests are checked against. The columns are unbounded `text`: the caps are this service's, and the SPA mirrors them. The
 * Italian codes (`vatNumber` is the partita IVA, `taxCode` the codice fiscale, `sdiCode` the e-invoicing recipient code) are free
 * text with a cap: foreign clients have none of them, so no checksum is asked (todos.md).
 */
export const CLIENT_FIELDS = {
  tradingName: text(200),
  vatNumber: text(32),
  taxCode: text(32),
  addressLine: text(200),
  postalCode: text(20),
  city: text(100),
  province: text(100),
  countryCode,
  email,
  phone: text(40),
  pec: email,
  sdiCode: text(16),
  billingEmail: email,
  billingAddressLine: text(200),
  billingPostalCode: text(20),
  billingCity: text(100),
  billingProvince: text(100),
  billingCountryCode: countryCode,
  iban,
  contactName: text(200),
  contactPhone: text(40),
  contactEmail: email
} as const satisfies Record<string, FieldReader>

export type ClientFieldName = keyof typeof CLIENT_FIELDS

/** The names, for a loop: `Object.keys` is typed `string[]`. */
export const CLIENT_FIELD_NAMES = Object.keys(CLIENT_FIELDS) as readonly ClientFieldName[]
