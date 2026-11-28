import { randomBytes } from 'node:crypto'

import type { MasterKeyRing } from '@thedoctorweb_agency/qpanel-common/encryption/masterKeyRing'
import { expect } from 'vitest'

import type { TestApp } from './app.mts'

/** A throwaway master key ring of random keys: no test reads the real key. Version 3, so a hard-coded `1` is caught. */
export const RING: MasterKeyRing = { current: 3, keys: new Map([[3, randomBytes(32)]]) }

/** Obviously made-up passwords: every test that asserts what is NOT in an answer looks for exactly this text. */
export const FAKE = 'an-obviously-made-up-password-1'
export const OTHER_FAKE = 'another-obviously-made-up-password-2'

/** The error codes of a response, in order. */
export const errorCodes = (response: { json: () => unknown }) =>
  ((response.json() as { errors?: { extensions: { code: string } }[] }).errors ?? []).map((error) => error.extensions.code)

/** The one statement that matches, with its parameters. */
export function sent(app: TestApp, pattern: RegExp): { sql: string; parameters: readonly unknown[] } {
  const found = app.fakeDb.queries.filter((query) => pattern.test(query.sql))

  expect(found).toHaveLength(1)

  return found[0] as { sql: string; parameters: readonly unknown[] }
}

/** What a test reports about a parameter that is a buffer: its length, never its bytes. */
export const shape = (parameters: readonly unknown[]) =>
  parameters.map((value) => (Buffer.isBuffer(value) ? `bytes:${value.length}` : value))

/** No statement parameter, no response and no reported error holds the plaintext, in any encoding the service could have used. */
export function expectNoPlaintext(app: TestApp, response: { text: string }, ...plaintexts: string[]) {
  for (const plaintext of plaintexts) {
    expect(response.text).not.toContain(plaintext)
    expect(JSON.stringify(app.reported)).not.toContain(plaintext)

    for (const { parameters } of app.fakeDb.queries) {
      for (const value of parameters) {
        if (Buffer.isBuffer(value)) expect(value.includes(Buffer.from(plaintext))).toBe(false)
        else expect(JSON.stringify(value)).not.toContain(plaintext)
      }
    }
  }
}
