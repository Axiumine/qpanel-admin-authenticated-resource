import { AppError } from '../../errors/appError.mts'
import { orInvalid, readOptionalText, readRequiredText } from '../../input/text.mts'
import { decodeIcon, type IconInput } from './icon.mts'

/** The caps of the registrar's texts. The column is unbounded `text`; these are the limits of this service, and the SPA's. */
export const REGISTRAR_NAME_MAX = 100
export const REGISTRAR_WEBSITE_URL_MAX = 2048

/** What `createRegistrar` receives: the schema makes `name` required. */
export interface RegistrarCreateInput {
  readonly name: string
  readonly websiteUrl?: string | null
  readonly icon?: IconInput | null
}

/** What `updateRegistrar` receives: every field may be absent, which leaves the column alone. */
export interface RegistrarUpdateInput {
  readonly name?: string | null
  readonly websiteUrl?: string | null
  readonly icon?: IconInput | null
}

/** The columns an operation writes, validated. A column that is absent here is not written. */
export interface RegistrarValues {
  name?: string
  websiteUrl?: string | null
  iconMime?: string | null
  iconBytes?: Buffer | null
}

/** The name, trimmed, 1 to 100 characters. A `null` (an update that names the field and gives no value) is as blank as `''`. */
export function readRegistrarName(raw: string | null): string {
  return readRequiredText(raw ?? '', REGISTRAR_NAME_MAX)
}

/**
 * The site's address, as typed (trimmed), or `null` when blank. It must parse as an absolute `http` or `https` URL: the SPA
 * renders it as a link, and a `javascript:` or `data:` address in a link is a script. And it must carry no user name and no password
 * (`https://user:password@host`): a credential does not belong in a column that is listed, rendered as a link and copied around.
 */
export function readWebsiteUrl(raw: string): string | null {
  const text = readOptionalText(raw, REGISTRAR_WEBSITE_URL_MAX)

  if (text === null) return null

  const url = orInvalid(URL.parse(text))

  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new AppError('BAD_USER_INPUT')

  if (url.username !== '' || url.password !== '') throw new AppError('BAD_USER_INPUT')

  return text
}

/**
 * The columns of the site and the icon. `websiteUrl: null` or blank clears the address. `icon`: **absent leaves the icon alone**,
 * `null` removes it, an object replaces it (`decodeIcon`); both icon columns always move together, as the table's constraint
 * requires.
 */
function readSiteAndIcon(input: RegistrarUpdateInput): RegistrarValues {
  const values: RegistrarValues = {}

  if (input.websiteUrl !== undefined) values.websiteUrl = input.websiteUrl === null ? null : readWebsiteUrl(input.websiteUrl)

  if (input.icon === null) {
    values.iconMime = null
    values.iconBytes = null
  } else if (input.icon !== undefined) {
    const icon = decodeIcon(input.icon)

    values.iconMime = icon.mime
    values.iconBytes = icon.bytes
  }

  return values
}

/** The row `createRegistrar` inserts. */
export function readRegistrarCreate(input: RegistrarCreateInput): RegistrarValues & { name: string } {
  return { ...readSiteAndIcon(input), name: readRegistrarName(input.name) }
}

/** The columns `updateRegistrar` sets: only what the input names. */
export function readRegistrarUpdate(input: RegistrarUpdateInput): RegistrarValues {
  return { ...readSiteAndIcon(input), ...(input.name === undefined ? {} : { name: readRegistrarName(input.name) }) }
}
