import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { openTestDatabase } from '../support/db.mts'
import { gql, newRunPrefix } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * The page-note operations against the real thing: PostgreSQL as `qpanel_test_app` and the Redis cluster as `qpanel_dev`. The
 * page of this file's notes carries its run prefix, so it meets no other test's row.
 */
const PAGE = `/${newRunPrefix()}page`

let service: LiveService
let db: Kysely<Database>
let authorization: string

beforeAll(async () => {
  db = openTestDatabase()
  service = await startLiveService()
  authorization = (await service.login()).authorization
})

afterAll(async () => {
  await db.deleteFrom('pageNote').where('page', '=', PAGE).execute()
  await service.stop()
  await db.destroy()
})

const READ = 'query ($page: String!) { pageNote(page: $page) { body } }'
const SAVE = 'mutation ($page: String!, $body: String!) { savePageNote(page: $page, body: $body) { body } }'

describe('a page note', () => {
  const read = () => gql(service, authorization, READ, { page: PAGE })
  const save = (body: string) => gql(service, authorization, SAVE, { page: PAGE, body })

  it('is written, rewritten and, saved blank, deleted', async () => {
    expect(await read()).toEqual({ data: { pageNote: null } })

    expect(await save('first')).toEqual({ data: { savePageNote: { body: 'first' } } })
    expect(await save('second')).toEqual({ data: { savePageNote: { body: 'second' } } })
    expect(await read()).toEqual({ data: { pageNote: { body: 'second' } } })

    expect(await save('')).toEqual({ data: { savePageNote: null } })
    expect(await read()).toEqual({ data: { pageNote: null } })
    expect(service.reported).toEqual([])
  })
})
