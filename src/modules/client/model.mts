import type { ClientNoteTable, ClientTable } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

/** The client as GraphQL answers it: the row, with its dates as ISO 8601 text. Its notes are a field of their own. */
export type ClientView = Omit<Selectable<ClientTable>, 'archivedAt' | 'createdAt' | 'updatedAt'> & {
  readonly archivedAt: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export interface ClientNoteView {
  readonly id: string
  readonly idClient: string
  readonly body: string
  readonly createdAt: string
  readonly updatedAt: string
}

export function toClient(row: Selectable<ClientTable>): ClientView {
  return {
    ...row,
    archivedAt: row.archivedAt === null ? null : row.archivedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}

export function toClientNote(row: Selectable<ClientNoteTable>): ClientNoteView {
  return {
    id: row.id,
    idClient: row.idClient,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
