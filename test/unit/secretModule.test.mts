import { randomBytes } from 'node:crypto'

import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { MasterKeyRing } from '@axiumine/qpanel-common/encryption/masterKeyRing'
import { encryptSecret, type SecretPurpose } from '@axiumine/qpanel-common/encryption/secretCipher'
import { RATE_LIMITS } from '@axiumine/qpanel-common/session/rateLimit'
import type { Kysely } from 'kysely'
import { afterEach, describe, expect, it } from 'vitest'

import { ERROR_DEFINITIONS } from '../../src/errors/codes.mts'
import { updateWithSecrets } from '../../src/modules/secret/store.mts'
import { startTestApp, type TestApp } from '../support/app.mts'
import {
  KEYS,
  liveSession,
  mergeRedis,
  OTHER_FAMILY,
  OWN_FAMILY,
  passwordChecked,
  passwordCheckKey
} from '../support/session.mts'

/**
 * `revealSecret` over the real Koa and Apollo stack, a fake PostgreSQL and a throwaway master key ring: what it sends and in which order,
 * the one audit row, the rate limit that comes before any read, and the failures that must answer nothing but a generic error. The
 * secret rows are made here with the cipher itself; no test calls the decrypt function: the mutation is the only way to read one back.
 */
let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

const KEY_ONE = randomBytes(32)
const KEY_TWO = randomBytes(32)
const RING: MasterKeyRing = { current: 1, keys: new Map([[1, KEY_ONE]]) }
/** An obviously made-up password: every test that asserts what is NOT in an answer looks for exactly this text. */
const FAKE = 'an-obviously-made-up-password-1'

const SECRET = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0003'
const OTHER = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0004'
const USER_AGENT = 'qpanel-test/reveal-secret'
const REVEAL = 'mutation ($id: ID!) { revealSecret(id: $id) }'
const SELECT = 'select * from "qpanel"."secret" where "id" = $1'
const AUDIT =
  'insert into "qpanel"."audit_event" ("action", "entity_type", "entity_id", "ip", "user_agent", "detail") values ($1, $2, $3, $4, $5, $6)'
/** The caller is the login `OWN_FAMILY`: its allowance is counted under the family, not under the admin. */
const LIMIT_KEY = KEYS.rateLimit('reveal', OWN_FAMILY)
const FIXED_500 = {
  errors: [{ message: ERROR_DEFINITIONS.INTERNAL_SERVER_ERROR.message, extensions: { code: 'INTERNAL_SERVER_ERROR' } }],
  data: null
}

/** The row of a secret as PostgreSQL answers it, made with the cipher under `ring`. */
function secretRow(
  plaintext: string,
  options: { ring?: MasterKeyRing; id?: string; boundTo?: string; storedPurpose?: string; keyVersion?: number } = {}
): Record<string, unknown> {
  const id = options.id ?? SECRET
  const sealed = encryptSecret(options.ring ?? RING, {
    id: options.boundTo ?? id,
    purpose: 'db_account.password' as SecretPurpose,
    plaintext
  })

  return {
    id,
    purpose: options.storedPurpose ?? 'db_account.password',
    ciphertext: sealed.ciphertext,
    iv: sealed.iv,
    auth_tag: sealed.authTag,
    wrapped_dek: sealed.wrappedDek,
    key_version: options.keyVersion ?? sealed.keyVersion,
    rotated_at: null,
    created_at: new Date('2026-11-28T10:00:00.000Z'),
    updated_at: new Date('2026-11-28T10:00:00.000Z')
  }
}

async function start(
  row: Record<string, unknown> | undefined,
  config: {
    ring?: MasterKeyRing
    counters?: Record<string, number>
    failsOn?: RegExp
    onRead?: (app: TestApp) => void
    /** The login of the caller; `OWN_FAMILY` unless told. The password was typed in it just now, so a reveal asks for nothing. */
    familyId?: string
  } = {}
): Promise<TestApp> {
  const familyId = config.familyId ?? OWN_FAMILY

  running = await startTestApp({
    masterKeyRing: config.ring ?? RING,
    redis: mergeRedis(
      liveSession(1800, { adminId: '1', email: 'admin@example.test', familyId }),
      passwordChecked(familyId),
      ...(config.counters === undefined ? [] : [{ counters: config.counters }])
    ),
    db: {
      ...(config.failsOn === undefined ? {} : { failsOn: config.failsOn }),
      rows: (sql) => {
        if (sql !== SELECT) return []

        if (running !== undefined) config.onRead?.(running)

        return row === undefined ? [] : [row]
      }
    }
  })

  return running
}

const reveal = (app: TestApp, id = SECRET) => app.post({ query: REVEAL, variables: { id } }, { 'user-agent': USER_AGENT })

const errorCodes = (response: { json: () => unknown }) =>
  ((response.json() as { errors?: { extensions: { code: string } }[] }).errors ?? []).map((error) => error.extensions.code)

describe('updateWithSecrets', () => {
  it('writes the owner with the pointers that move, and names no other column', async () => {
    const written: unknown[] = []
    const ring = { current: 1, keys: new Map([[1, randomBytes(32)]]) }

    // No value is given, so no statement is run: the transaction is never touched.
    await updateWithSecrets(
      {} as Kysely<Database>,
      ring,
      [{ column: 'idSecret', purpose: 'ssh_user.password', idSecret: null, value: undefined }],
      async (pointers) => void written.push(pointers)
    )

    expect(written).toStrictEqual([{}])
  })
})

describe('revealSecret', () => {
  it('answers the plaintext, after one read of the row and one audit row, and nothing else', async () => {
    const app = await start(secretRow(FAKE))
    const response = await reveal(app)

    expect(response.json()).toStrictEqual({ data: { revealSecret: FAKE } })
    expect(app.fakeDb.queries).toStrictEqual([
      { sql: SELECT, parameters: [SECRET] },
      { sql: AUDIT, parameters: ['secret_revealed', 'secret', SECRET, '127.0.0.1', USER_AGENT, '{}'] }
    ])
    expect(app.fakeDb.transactions).toStrictEqual([])
    expect(app.reported).toStrictEqual([])
  })

  it('answers a password exactly as it was stored: spaces, case and characters of every width', async () => {
    const odd = '  Pa ssé\u{1F511}中  '
    const app = await start(secretRow(odd))

    expect((await reveal(app)).json()).toStrictEqual({ data: { revealSecret: odd } })
  })

  it('counts one hit of the reveal limiter for the login before it reads anything, and asks for the password check after it', async () => {
    let seen: string[] = []
    const app = await start(secretRow(FAKE), { onRead: (current) => (seen = [...current.redis.calls]) })

    await reveal(app)

    expect(RATE_LIMITS.revealSecret).toStrictEqual({ bucket: 'reveal', limit: 30, windowSeconds: 60 })
    expect(seen.slice(-3)).toStrictEqual([`incr ${LIMIT_KEY}`, `expire ${LIMIT_KEY}`, `hGet ${passwordCheckKey(OWN_FAMILY)} at`])
    expect(app.redis.calls.filter((call) => call.startsWith('incr '))).toStrictEqual([`incr ${LIMIT_KEY}`])
  })

  // A thief who holds one access token spends that login's allowance and nobody else's.
  it('counts the calls of a login on their own, not those of the admin or of another login', async () => {
    const app = await start(secretRow(FAKE), {
      counters: { [KEYS.rateLimit('reveal', '1')]: 30, [KEYS.rateLimit('reveal', OTHER_FAMILY)]: 30 }
    })

    expect((await reveal(app)).json()).toStrictEqual({ data: { revealSecret: FAKE } })
    expect(app.redis.calls.filter((call) => call.startsWith('incr '))).toStrictEqual([`incr ${LIMIT_KEY}`])
  })

  it('refuses the call of a login whose own allowance is spent', async () => {
    const app = await start(secretRow(FAKE), { counters: { [LIMIT_KEY]: 30 } })

    expect(errorCodes(await reveal(app))).toStrictEqual(['RATE_LIMITED'])
  })

  it('lets the thirtieth call of the minute through', async () => {
    const app = await start(secretRow(FAKE), { counters: { [LIMIT_KEY]: 29 } })

    expect((await reveal(app)).json()).toStrictEqual({ data: { revealSecret: FAKE } })
  })

  it('answers RATE_LIMITED from the thirty-first call, with no read and no audit row', async () => {
    const app = await start(secretRow(FAKE), { counters: { [LIMIT_KEY]: 30 } })
    const response = await reveal(app)

    expect(errorCodes(response)).toStrictEqual(['RATE_LIMITED'])
    expect(app.fakeDb.statements).toStrictEqual([])
    expect(response.text).not.toContain(FAKE)
  })

  it('counts a call for an id that names nothing, and for one that is no UUID', async () => {
    const app = await start(undefined)

    await reveal(app, OTHER)
    await reveal(app, 'nope')

    expect(app.redis.calls.filter((call) => call.startsWith('incr '))).toStrictEqual([`incr ${LIMIT_KEY}`, `incr ${LIMIT_KEY}`])
  })

  it('answers NOT_FOUND for an id that names no secret, with no audit row', async () => {
    const app = await start(undefined)
    const response = await reveal(app, OTHER)

    expect(errorCodes(response)).toStrictEqual(['NOT_FOUND'])
    expect(app.fakeDb.queries).toStrictEqual([{ sql: SELECT, parameters: [OTHER] }])
  })

  it('answers NOT_FOUND for an id that is no UUID, without a statement', async () => {
    const app = await start(secretRow(FAKE))
    const response = await reveal(app, 'nope')

    expect(errorCodes(response)).toStrictEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toStrictEqual([])
  })

  it('binds the ciphertext to the id the database holds, so an id written in capitals still reveals, and the audit row has the stored id', async () => {
    const app = await start(secretRow(FAKE))
    const response = await reveal(app, SECRET.toUpperCase())

    expect(response.json()).toStrictEqual({ data: { revealSecret: FAKE } })
    expect(app.fakeDb.queries[1]?.parameters[2]).toBe(SECRET)
  })

  it('reveals a secret written under an older key version, while the ring holds it', async () => {
    const old: MasterKeyRing = { current: 1, keys: new Map([[1, KEY_ONE]]) }
    const current: MasterKeyRing = {
      current: 2,
      keys: new Map([
        [1, KEY_ONE],
        [2, KEY_TWO]
      ])
    }
    const app = await start(secretRow(FAKE, { ring: old }), { ring: current })

    expect((await reveal(app)).json()).toStrictEqual({ data: { revealSecret: FAKE } })
  })

  it('reveals a secret written under the current key version', async () => {
    const current: MasterKeyRing = {
      current: 2,
      keys: new Map([
        [1, KEY_ONE],
        [2, KEY_TWO]
      ])
    }
    const app = await start(secretRow(FAKE, { ring: current }), { ring: current })

    expect((await reveal(app)).json()).toStrictEqual({ data: { revealSecret: FAKE } })
  })

  it.each([
    ['a key version the ring does not hold', { keyVersion: 7 }, 'SecretDecryptionError'],
    ['a ciphertext made for another secret', { boundTo: OTHER }, 'SecretDecryptionError'],
    ['a purpose that is no purpose of this platform', { storedPurpose: 'something.else' }, 'SecretInputError']
  ])('answers a generic 500, reports only the error name and writes no audit row for %s', async (_label, options, name) => {
    const app = await start(secretRow(FAKE, options))
    const response = await reveal(app)

    expect(response.json()).toStrictEqual(FIXED_500)
    expect(app.fakeDb.statements).toStrictEqual([SELECT])
    expect(app.reported).toHaveLength(1)
    expect((app.reported[0] as Error).name).toBe(name)
    expect(response.text).not.toContain(FAKE)
  })

  it('answers the same generic 500 for a key that is not the one that sealed it', async () => {
    const other: MasterKeyRing = { current: 1, keys: new Map([[1, KEY_TWO]]) }
    const app = await start(secretRow(FAKE), { ring: other })
    const response = await reveal(app)

    expect(response.json()).toStrictEqual(FIXED_500)
    expect(app.fakeDb.statements).toStrictEqual([SELECT])
    expect((app.reported[0] as Error).name).toBe('SecretDecryptionError')
  })

  it('answers the same generic 500 for a ciphertext with a byte flipped', async () => {
    const row = secretRow(FAKE)
    const ciphertext = Buffer.from(row['ciphertext'] as Buffer)

    ciphertext[0] = (ciphertext[0] ?? 0) ^ 1

    const app = await start({ ...row, ciphertext })
    const response = await reveal(app)

    expect(response.json()).toStrictEqual(FIXED_500)
    expect(app.fakeDb.statements).toStrictEqual([SELECT])
  })

  it('answers nothing but a generic 500 when the audit row cannot be written: it fails closed', async () => {
    const app = await start(secretRow(FAKE), { failsOn: /audit_event/u })
    const response = await reveal(app)

    expect(response.json()).toStrictEqual(FIXED_500)
    expect(app.fakeDb.statements).toStrictEqual([SELECT, AUDIT])
    expect(response.text).not.toContain(FAKE)
    expect(app.reported).toHaveLength(1)
    expect(JSON.stringify(app.reported)).not.toContain(FAKE)
  })

  it('writes the audit row with the empty detail and no value of the secret in any parameter', async () => {
    const app = await start(secretRow(FAKE))

    await reveal(app)

    const parameters = app.fakeDb.queries[1]?.parameters ?? []

    expect(parameters).toHaveLength(6)
    expect(parameters.at(-1)).toBe('{}')
    expect(JSON.stringify(parameters)).not.toContain(FAKE)
  })

  it('is a mutation: a query for it is refused by validation, and nothing is read', async () => {
    const app = await start(secretRow(FAKE))
    const response = await app.post({ query: `query { revealSecret(id: "${SECRET}") }` })

    expect(errorCodes(response)).toStrictEqual(['BAD_REQUEST'])
    expect(app.fakeDb.statements).toStrictEqual([])
    expect(response.text).not.toContain(FAKE)
  })
})

describe('what the account operations store', () => {
  const ACCOUNT = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0002'
  const INSTANCE = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
  const ACCOUNT_ROW = {
    id: ACCOUNT,
    id_db_instance: INSTANCE,
    username: 'root',
    auth_database: null,
    host_pattern: null,
    roles: [],
    id_secret: SECRET,
    notes: null,
    created_at: new Date(),
    updated_at: new Date()
  }

  /** Runs one account operation over a fake database, and answers the statements it sent. */
  async function store(query: string, variables: Record<string, unknown>) {
    const first = await startTestApp({
      masterKeyRing: RING,
      db: {
        rows: (sql) => {
          if (sql.startsWith('select "engine"')) return [{ engine: 'postgres' }]
          if (sql.startsWith('select uuidv7')) return [{ id: SECRET }]
          if (sql.startsWith('select "qpanel"."db_account"."id_secret"')) return [{ id_secret: SECRET, engine: 'postgres' }]
          if (sql.startsWith('update "qpanel"."secret"')) return [{ id: SECRET }]

          return /db_account/u.test(sql) ? [ACCOUNT_ROW] : []
        }
      }
    })

    try {
      await first.post({ query, variables })

      return first.fakeDb.queries
    } finally {
      await first.stop()
    }
  }

  it('is a secret revealSecret reads back, for a password written by createDbAccount', async () => {
    const queries = await store('mutation ($input: DbAccountInput!) { createDbAccount(input: $input) { id } }', {
      input: { idDbInstance: INSTANCE, username: 'root', password: FAKE }
    })
    const [id, purpose, ciphertext, iv, authTag, wrappedDek, keyVersion] =
      queries.find((query) => query.sql.startsWith('insert into "qpanel"."secret"'))?.parameters ?? []
    const app = await start({ id, purpose, ciphertext, iv, auth_tag: authTag, wrapped_dek: wrappedDek, key_version: keyVersion })

    expect((await reveal(app)).json()).toStrictEqual({ data: { revealSecret: FAKE } })
  })

  it('is a secret revealSecret reads back, for a password replaced in place by updateDbAccount', async () => {
    const queries = await store(
      'mutation ($id: ID!, $input: DbAccountUpdateInput!) { updateDbAccount(id: $id, input: $input) { id } }',
      { id: ACCOUNT, input: { password: FAKE } }
    )
    const [ciphertext, iv, authTag, wrappedDek, keyVersion, id] =
      queries.find((query) => query.sql.startsWith('update "qpanel"."secret"'))?.parameters ?? []
    const app = await start({
      id,
      purpose: 'db_account.password',
      ciphertext,
      iv,
      auth_tag: authTag,
      wrapped_dek: wrappedDek,
      key_version: keyVersion
    })

    expect((await reveal(app)).json()).toStrictEqual({ data: { revealSecret: FAKE } })
  })
})
