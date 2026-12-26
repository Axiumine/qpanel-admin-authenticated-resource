import { readRequiredText } from '../../input/text.mts'

/** The longest name of a GPU model. The column is unbounded; this is the limit of this service, and the SPA's. */
export const GPU_NAME_MAX = 100

/** What `createGpu` and `updateGpu` receive: the name is all a model has, and the schema makes it required. */
export interface GpuInput {
  readonly name: string
}

/** The name, trimmed, 1 to 100 characters. */
export function readGpuName(raw: string): string {
  return readRequiredText(raw, GPU_NAME_MAX)
}
