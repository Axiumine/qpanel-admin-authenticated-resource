import { readNotes, readOptionalText, readRequiredText } from '../../input/text.mts'

/** The caps of the datacenter's texts. The columns are unbounded `text`; these are the limits of this service, and the SPA's. */
export const DATACENTER_NAME_MAX = 100
export const DATACENTER_PROVIDER_MAX = 100
export const DATACENTER_REGION_MAX = 100

/** The fields of a datacenter as an operation receives them: every one may be absent. `name` takes no `null`; the others do (which clears them). */
export interface DatacenterFieldsInput {
  readonly name?: string | null
  readonly provider?: string | null
  readonly region?: string | null
  readonly notes?: string | null
}

/** What `createDatacenter` receives: the schema makes `name` required. */
export type DatacenterCreateInput = DatacenterFieldsInput & { readonly name: string }

/** What `updateDatacenter` receives: every field may be absent, which leaves the column alone. */
export type DatacenterUpdateInput = DatacenterFieldsInput

/** The columns an operation writes, validated. A column that is absent here is not written. */
export interface DatacenterValues {
  name?: string
  provider?: string | null
  region?: string | null
  notes?: string | null
}

/** The name, trimmed, 1 to 100 characters. A `null` (an update that names the field and gives no value) is as blank as `''`. */
export function readDatacenterName(raw: string | null): string {
  return readRequiredText(raw ?? '', DATACENTER_NAME_MAX)
}

/** An optional text: trimmed, `null` for a blank one and for a `null`, `BAD_USER_INPUT` for one over `max` characters. */
function readOptional(raw: string | null, max: number): string | null {
  return raw === null ? null : readOptionalText(raw, max)
}

/** The columns the input names besides the name, each validated. A field the input does not name is not in the answer. */
function readDatacenterFields(input: DatacenterFieldsInput): DatacenterValues {
  const values: DatacenterValues = {}

  if (input.provider !== undefined) values.provider = readOptional(input.provider, DATACENTER_PROVIDER_MAX)
  if (input.region !== undefined) values.region = readOptional(input.region, DATACENTER_REGION_MAX)
  if (input.notes !== undefined) values.notes = readNotes(input.notes)

  return values
}

/** The row `createDatacenter` inserts. */
export function readDatacenterCreate(input: DatacenterCreateInput): DatacenterValues & { name: string } {
  return { ...readDatacenterFields(input), name: readDatacenterName(input.name) }
}

/** The columns `updateDatacenter` sets: only what the input names. */
export function readDatacenterUpdate(input: DatacenterUpdateInput): DatacenterValues {
  return {
    ...readDatacenterFields(input),
    ...(input.name === undefined ? {} : { name: readDatacenterName(input.name) })
  }
}
