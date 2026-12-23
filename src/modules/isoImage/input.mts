import { readRequiredText } from '../../input/text.mts'
import { decodeIcon, type IconInput } from '../registrar/icon.mts'

/** The longest name of an ISO image. The column is unbounded; this is the limit of this service, and the SPA's. */
export const ISO_IMAGE_NAME_MAX = 100

/** What `createIsoImage` receives: the schema makes `name` required. */
export interface IsoImageCreateInput {
  readonly name: string
  readonly image?: IconInput | null
}

/** What `updateIsoImage` receives: every field may be absent, which leaves the column alone. */
export interface IsoImageUpdateInput {
  readonly name?: string | null
  readonly image?: IconInput | null
}

/** The columns an operation writes, validated. A column that is absent here is not written. */
export interface IsoImageValues {
  name?: string
  imageMime?: string | null
  imageBytes?: Buffer | null
}

/** The name, trimmed, 1 to 100 characters. A `null` (an update that names the field and gives no value) is as blank as `''`. */
export function readIsoImageName(raw: string | null): string {
  return readRequiredText(raw ?? '', ISO_IMAGE_NAME_MAX)
}

/**
 * The picture's two columns, which always move together: absent leaves the picture alone, `null` removes it, an object replaces
 * it, by the rules of a registrar's icon (`decodeIcon`).
 */
function readPicture(input: IsoImageUpdateInput): IsoImageValues {
  if (input.image === undefined) return {}
  if (input.image === null) return { imageMime: null, imageBytes: null }

  const picture = decodeIcon(input.image)

  return { imageMime: picture.mime, imageBytes: picture.bytes }
}

/** The row `createIsoImage` inserts. */
export function readIsoImageCreate(input: IsoImageCreateInput): IsoImageValues & { name: string } {
  return { ...readPicture(input), name: readIsoImageName(input.name) }
}

/** The columns `updateIsoImage` sets: only what the input names. */
export function readIsoImageUpdate(input: IsoImageUpdateInput): IsoImageValues {
  return { ...readPicture(input), ...(input.name === undefined ? {} : { name: readIsoImageName(input.name) }) }
}
