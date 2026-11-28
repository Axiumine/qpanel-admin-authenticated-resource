import { randomBytes } from 'node:crypto'

import type { LiveService } from './service.mts'

export interface GraphQLAnswer {
  readonly data: Record<string, unknown> | null
  readonly errors?: readonly { readonly message: string; readonly extensions: { readonly code: string } }[]
}

/** One GraphQL operation against the live service, as the SPA sends it (a POST of JSON, the admin's access token). */
export async function gql(
  service: LiveService,
  authorization: string,
  query: string,
  variables: Record<string, unknown> = {}
): Promise<GraphQLAnswer> {
  const response = await fetch(`${service.url}/admin-authenticated-resource`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization },
    body: JSON.stringify({ query, variables })
  })

  return (await response.json()) as GraphQLAnswer
}

/** The error codes of an answer, in order. */
export function codesOf(answer: GraphQLAnswer): string[] {
  return (answer.errors ?? []).map((error) => error.extensions.code)
}

/**
 * A prefix no other run shares, for the names of the rows a test file creates (`test-<run id>-...`). The tests of every service and
 * every Stryker worker share `qpanel_test`, so a test filters what it reads by its prefix and deletes only what carries it. A
 * killed mutant leaves rows nobody reads again.
 */
export function newRunPrefix(): string {
  return `test-${randomBytes(4).toString('hex')}-`
}

/** The bytes of a PNG as far as the service looks: the signature, then filler. */
export function pngBytes(size = 24): Buffer {
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(size - 8, 7)])
}
