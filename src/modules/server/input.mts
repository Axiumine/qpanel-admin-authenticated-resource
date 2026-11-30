import { readNotes, readRequiredText } from '../../input/text.mts'

/** The longest server name. The column is unbounded; this is the limit of this service, and the SPA's. */
export const SERVER_NAME_MAX = 100

/** The fields of a server as an operation receives them: every one may be absent. `name` takes no `null`; `notes` does (which clears it). */
export interface ServerFieldsInput {
  readonly name?: string | null
  readonly notes?: string | null
}

/** What `createServer` receives: the schema makes `idDatacenter` and `name` required. */
export type ServerCreateInput = ServerFieldsInput & { readonly idDatacenter: string; readonly name: string }

/** What `updateServer` receives: every field may be absent. A server does not move to another datacenter. */
export type ServerUpdateInput = ServerFieldsInput

/** The columns an operation writes, validated. A column that is absent here is not written. */
export interface ServerValues {
  name?: string
  notes?: string | null
}

/** The name, trimmed, 1 to 100 characters. A `null` (an update that names the field and gives no value) is as blank as `''`. */
export function readServerName(raw: string | null): string {
  return readRequiredText(raw ?? '', SERVER_NAME_MAX)
}

/** The columns `updateServer` sets: only what the input names. */
export function readServerUpdate(input: ServerUpdateInput): ServerValues {
  const values: ServerValues = {}

  if (input.name !== undefined) values.name = readServerName(input.name)
  if (input.notes !== undefined) values.notes = readNotes(input.notes)

  return values
}

/** The row `createServer` inserts (without its datacenter). */
export function readServerCreate(input: ServerFieldsInput & { readonly name: string }): ServerValues & { name: string } {
  return { ...readServerUpdate(input), name: readServerName(input.name) }
}
