import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { openTestDatabase } from '../support/db.mts'
import { codesOf, gql, newRunPrefix } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * The system users against the real thing: PostgreSQL as `qpanel_test_app` (the unique names, the check, the cascade, the trigger
 * that deletes the password) with the master key ring file of a throwaway key, and the Redis cluster as `qpanel_dev` (the session).
 * Every datacenter carries this file's run prefix, and its servers and their users go with them. Every password here is made up.
 */
const PREFIX = newRunPrefix()
const MISSING = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'
const PASSWORD = 'an-obviously-made-up-system-password'
const SECOND_PASSWORD = 'a-second-obviously-made-up-system-password'

let service: LiveService
let db: Kysely<Database>
let authorization: string

beforeAll(async () => {
  db = openTestDatabase()
  service = await startLiveService()
  authorization = (await service.login()).authorization
})

afterAll(async () => {
  await clean()
  await service.stop()
  await db.destroy()
})

afterEach(clean)

async function clean() {
  const servers = await db
    .selectFrom('server')
    .innerJoin('datacenter', 'datacenter.id', 'server.idDatacenter')
    .select('server.id')
    .where('datacenter.name', 'like', `${PREFIX}%`)
    .execute()
  const ids = servers.map((row) => row.id)

  if (ids.length > 0) await db.deleteFrom('server').where('id', 'in', ids).execute()

  await db.deleteFrom('datacenter').where('name', 'like', `${PREFIX}%`).execute()
}

const USER = 'id idServer username shell notes hasPassword passwordSecretId createdAt updatedAt'
const CREATE = `mutation ($input: SystemUserInput!) { createSystemUser(input: $input) { ${USER} } }`
const UPDATE = `mutation ($id: ID!, $input: SystemUserUpdateInput!) { updateSystemUser(id: $id, input: $input) { ${USER} } }`
const DELETE = 'mutation ($id: ID!) { deleteSystemUser(id: $id) }'
const GET_SERVER = `query ($id: ID!) { server(id: $id) { systemUsers { ${USER} } } }`
const DELETE_SERVER = 'mutation ($id: ID!) { deleteServer(id: $id) }'

interface User {
  id: string
  idServer: string
  username: string
  shell: string | null
  notes: string | null
  hasPassword: boolean
  passwordSecretId: string | null
  createdAt: string
  updatedAt: string
}

const run = (query: string, variables: Record<string, unknown>) => gql(service, authorization, query, variables)

/** The one field of an answer without errors. */
async function ok<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const answer = await run(query, variables)

  expect(answer.errors).toBeUndefined()

  return Object.values(answer.data ?? {})[0] as T
}

const refused = async (query: string, variables: Record<string, unknown>) => codesOf(await run(query, variables))

let datacenters = 0

async function server(name: string): Promise<string> {
  datacenters += 1

  const datacenter = await db
    .insertInto('datacenter')
    .values({ name: `${PREFIX}center-${datacenters}`, region: 'rack 1' })
    .returning('id')
    .executeTakeFirstOrThrow()
  const row = await db
    .insertInto('server')
    .values({ idDatacenter: datacenter.id, name })
    .returning('id')
    .executeTakeFirstOrThrow()

  return row.id
}

const create = (idServer: string, input: Record<string, unknown> = {}) =>
  ok<User>(CREATE, { input: { idServer, username: 'deploy', ...input } })

const users = async (id: string) => (await ok<{ systemUsers: User[] }>(GET_SERVER, { id })).systemUsers

const secretRow = async (id: string) => await db.selectFrom('secret').selectAll().where('id', '=', id).executeTakeFirst()

/** What `revealSecret` answers for the secret. */
const reveal = (id: string) => ok<string>('mutation ($id: ID!) { revealSecret(id: $id) }', { id })

describe('the system users of a server', () => {
  it('takes a name alone, and lists the users by name ignoring case', async () => {
    const idServer = await server('web1')
    const zed = await create(idServer, { username: ' zed ' })
    const ada = await create(idServer, { username: 'Ada' })

    expect(zed).toMatchObject({ username: 'zed', shell: null, notes: null, hasPassword: false, passwordSecretId: null })
    expect(await users(idServer)).toStrictEqual([ada, zed])
  })

  it('keeps a shell, a note and a password: stored for its purpose, revealed, replaced in place, removed', async () => {
    const idServer = await server('web1')
    const made = await create(idServer, { shell: ' /bin/bash ', notes: ' the deploy account ', password: PASSWORD })
    const idSecret = made.passwordSecretId as string

    expect(made).toMatchObject({ shell: '/bin/bash', notes: 'the deploy account', hasPassword: true })
    expect(JSON.stringify(made)).not.toContain(PASSWORD)
    expect(await secretRow(idSecret)).toMatchObject({ purpose: 'system_user.password' })
    expect(await reveal(idSecret)).toBe(PASSWORD)

    const replaced = await ok<User>(UPDATE, { id: made.id, input: { password: SECOND_PASSWORD } })

    expect(replaced).toMatchObject({ shell: '/bin/bash', passwordSecretId: idSecret })
    expect(await reveal(idSecret)).toBe(SECOND_PASSWORD)

    const cleared = await ok<User>(UPDATE, { id: made.id, input: { shell: null, notes: '', password: null } })

    expect(cleared).toMatchObject({ shell: null, notes: null, hasPassword: false, passwordSecretId: null })
    expect(await secretRow(idSecret)).toBeUndefined()
  })

  it('has a name that is unique on its server', async () => {
    const idServer = await server('web1')
    await create(idServer)
    const other = await create(idServer, { username: 'www-data' })

    expect(await refused(CREATE, { input: { idServer, username: 'deploy' } })).toStrictEqual(['CONFLICT'])
    expect(await refused(UPDATE, { id: other.id, input: { username: 'deploy' } })).toStrictEqual(['CONFLICT'])
    await create(await server('web2'))
  })

  it('deletes a user with its password, and every user with their server', async () => {
    const idServer = await server('web1')
    const first = await create(idServer, { password: PASSWORD })
    const second = await create(idServer, { username: 'two', password: PASSWORD })

    expect(await ok(DELETE, { id: first.id })).toBe(true)
    expect(await secretRow(first.passwordSecretId as string)).toBeUndefined()
    expect(await refused(DELETE, { id: first.id })).toStrictEqual(['NOT_FOUND'])

    expect(await ok(DELETE_SERVER, { id: idServer })).toBe(true)
    expect(await secretRow(second.passwordSecretId as string)).toBeUndefined()
  })

  it('needs a server and a user that exist', async () => {
    expect(await refused(CREATE, { input: { idServer: MISSING, username: 'a' } })).toStrictEqual(['NOT_FOUND'])
    expect(await refused(UPDATE, { id: MISSING, input: {} })).toStrictEqual(['NOT_FOUND'])
  })
})
