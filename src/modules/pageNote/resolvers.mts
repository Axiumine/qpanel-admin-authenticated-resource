import type { PageNoteTable } from '@axiumine/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'
import { readOptionalText } from '../../input/text.mts'

/** The longest path a note can be kept under: far above any route of the panel, and small enough for the primary key. */
export const PAGE_PATH_MAX = 512

/** The same cap as a client note's body. */
export const PAGE_NOTE_BODY_MAX = 10_000

export interface PageNoteView {
  readonly page: string
  readonly body: string
  readonly updatedAt: string
}

const toPageNote = (row: Selectable<PageNoteTable>): PageNoteView => ({
  page: row.page,
  body: row.body,
  updatedAt: row.updatedAt.toISOString()
})

/** A page's path, taken as it is: trimming would file a note under another page than the one that asked. */
export function readPage(raw: string): string {
  if (!raw.startsWith('/') || raw.length > PAGE_PATH_MAX || raw.includes('\u0000')) throw new AppError('BAD_USER_INPUT')

  return raw
}

/** `Query.pageNote`. A page with no note is `null`, not `NOT_FOUND`: most pages have none. */
export async function getPageNote(
  _parent: unknown,
  args: { page: string },
  { db }: RequestContext
): Promise<PageNoteView | null> {
  const page = readPage(args.page)
  const row = await db.selectFrom('pageNote').selectAll().where('page', '=', page).executeTakeFirst()

  return row === undefined ? null : toPageNote(row)
}

/** `Mutation.savePageNote`: one statement, so two tabs saving at once leave one of the two texts and no conflict. */
export async function savePageNote(
  _parent: unknown,
  args: { page: string; body: string },
  { db }: RequestContext
): Promise<PageNoteView | null> {
  const page = readPage(args.page)
  const body = readOptionalText(args.body, PAGE_NOTE_BODY_MAX)

  if (body === null) {
    await db.deleteFrom('pageNote').where('page', '=', page).execute()

    return null
  }

  const row = await db
    .insertInto('pageNote')
    .values({ page, body })
    .onConflict((conflict) => conflict.column('page').doUpdateSet({ body }))
    .returningAll()
    .executeTakeFirstOrThrow()

  return toPageNote(row)
}

export const resolvers = {
  Query: { pageNote: getPageNote },
  Mutation: { savePageNote }
}
