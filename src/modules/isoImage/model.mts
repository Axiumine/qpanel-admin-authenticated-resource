import type { IsoImageTable } from '@axiumine/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

import { toDataUrl } from '../registrar/icon.mts'

/** The ISO image as GraphQL answers it. */
export interface IsoImageView {
  readonly id: string
  readonly name: string
  /** `data:<mime>;base64,...`, or `null` when the image has no picture. */
  readonly imageDataUrl: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export function toIsoImage(row: Selectable<IsoImageTable>): IsoImageView {
  return {
    id: row.id,
    name: row.name,
    imageDataUrl:
      row.imageMime === null || row.imageBytes === null ? null : toDataUrl({ mime: row.imageMime, bytes: row.imageBytes }),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
