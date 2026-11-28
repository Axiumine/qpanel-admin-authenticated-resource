import type { RegistrarTable } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

import { toDataUrl } from './icon.mts'

/** The registrar as GraphQL answers it. */
export interface RegistrarView {
  readonly id: string
  readonly name: string
  readonly websiteUrl: string | null
  /** `data:<mime>;base64,...`, or `null` when the registrar has no icon. */
  readonly iconDataUrl: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export function toRegistrar(row: Selectable<RegistrarTable>): RegistrarView {
  return {
    id: row.id,
    name: row.name,
    websiteUrl: row.websiteUrl,
    iconDataUrl:
      row.iconMime === null || row.iconBytes === null ? null : toDataUrl({ mime: row.iconMime, bytes: row.iconBytes }),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
