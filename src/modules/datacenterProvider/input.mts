import { ifGiven, orInvalid, readOptionalText, readRequiredText } from '../../input/text.mts'
import { decodeIcon, type IconInput } from '../registrar/icon.mts'
import { readWebsiteUrl } from '../registrar/input.mts'
import { readPassword } from '../secret/plaintext.mts'

/** The caps of the provider's texts. The columns are unbounded; these are the limits of this service, and the SPA's. */
export const DATACENTER_PROVIDER_NAME_MAX = 100
export const DATACENTER_PROVIDER_USERNAME_MAX = 128

/** A colour as `#rrggbb`: what a colour input of a browser gives, in either case. */
const COLOR = /^#[0-9a-f]{6}$/iu

/**
 * The fields of a provider as an operation receives them: every one may be absent. `name` takes no `null`; the others do.
 * `password` is **write-only**: absent leaves the stored password alone, `null` removes it, a string stores it (encrypted, by the
 * caller).
 */
export interface DatacenterProviderFieldsInput {
  readonly name?: string | null
  readonly websiteUrl?: string | null
  readonly username?: string | null
  readonly password?: string | null
  readonly logo?: IconInput | null
  readonly color?: string | null
}

/** What `createDatacenterProvider` receives: the schema makes `name` required. */
export type DatacenterProviderCreateInput = DatacenterProviderFieldsInput & { readonly name: string }

/** What `updateDatacenterProvider` receives: every field may be absent, which leaves the column alone. */
export type DatacenterProviderUpdateInput = DatacenterProviderFieldsInput

/** The columns an operation writes (the password is apart), validated. A column that is absent here is not written. */
export interface DatacenterProviderValues {
  name?: string
  websiteUrl?: string | null
  username?: string | null
  logoMime?: string | null
  logoBytes?: Buffer | null
  color?: string | null
}

/** The name, trimmed, 1 to 100 characters. A `null` (an update that names the field and gives no value) is as blank as `''`. */
export function readProviderName(raw: string | null): string {
  return readRequiredText(raw ?? '', DATACENTER_PROVIDER_NAME_MAX)
}

/** The colour, in lower case as the table holds it, or `null` for a blank one. */
export function readColor(raw: string): string | null {
  const text = raw.trim()

  return text === '' ? null : orInvalid(COLOR.test(text) ? text.toLowerCase() : null)
}

/** The logo, with the rules of a registrar's icon (`decodeIcon`): `null` removes it, and both columns always move together. */
function readLogo(raw: IconInput | null): Pick<DatacenterProviderValues, 'logoMime' | 'logoBytes'> {
  if (raw === null) return { logoMime: null, logoBytes: null }

  const { mime, bytes } = decodeIcon(raw)

  return { logoMime: mime, logoBytes: bytes }
}

/** The columns the input names besides the name, each validated. A field the input does not name is not in the answer. */
function readProviderFields(input: DatacenterProviderFieldsInput): DatacenterProviderValues {
  const values: DatacenterProviderValues = {}

  if (input.websiteUrl !== undefined) values.websiteUrl = input.websiteUrl === null ? null : readWebsiteUrl(input.websiteUrl)

  if (input.username !== undefined) {
    values.username = input.username === null ? null : readOptionalText(input.username, DATACENTER_PROVIDER_USERNAME_MAX)
  }

  if (input.logo !== undefined) Object.assign(values, readLogo(input.logo))
  if (input.color !== undefined) values.color = input.color === null ? null : readColor(input.color)

  return values
}

/**
 * The row `createDatacenterProvider` inserts and its password. A `null` password is none, as an absent one is. ⚠️ A plaintext
 * password: it goes to `src/modules/secret/` and nowhere else.
 */
export function readDatacenterProviderCreate(input: DatacenterProviderCreateInput): {
  values: DatacenterProviderValues & { name: string }
  password: string | undefined
} {
  return {
    values: { ...readProviderFields(input), name: readProviderName(input.name) },
    password: ifGiven(input.password, readPassword)
  }
}

/** The columns `updateDatacenterProvider` sets and what it does with the password: only what the input names. */
export function readDatacenterProviderUpdate(input: DatacenterProviderUpdateInput): {
  values: DatacenterProviderValues
  password: string | null | undefined
} {
  return {
    values: {
      ...readProviderFields(input),
      ...(input.name === undefined ? {} : { name: readProviderName(input.name) })
    },
    password: input.password === null ? null : ifGiven(input.password, readPassword)
  }
}
