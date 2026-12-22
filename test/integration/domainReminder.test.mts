import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { sendDomainReminders } from '../../src/reminders/reminders.mts'
import { openTestDatabase, useEmptyAdminTable } from '../support/db.mts'
import { createFakeMailer } from '../support/mailer.mts'

/**
 * The domain reminder against PostgreSQL as `qpanel_test_app`, with a mailer that sends nothing. The command reads every domain
 * close to its date, so the clock stands in the year 1100, where no other test has a domain; the admin lock, held around each
 * test, keeps two runs of this file apart. Every domain is named `test-remind-…` and a run first deletes what a killed one left.
 */
const NAME = 'test-remind-'
const NOW = Date.parse('1100-03-01T12:00:00.000Z')

let db: Kysely<Database>

beforeAll(() => {
  db = openTestDatabase()
})

afterAll(async () => {
  await db.destroy()
})

useEmptyAdminTable(() => db)

async function clean() {
  await db.deleteFrom('domain').where('name', 'like', `${NAME}%`).execute()
  await db.deleteFrom('client').where('legalName', 'like', `${NAME}%`).execute()
  await db.deleteFrom('registrar').where('name', 'like', `${NAME}%`).execute()
}

beforeEach(async () => {
  await clean()
  await db.insertInto('admin').values({ email: 'admin@example.test', passwordHash: 'not-a-hash' }).execute()
})

afterEach(clean)

async function domain(label: string, expiresOn: string): Promise<string> {
  const registrar = await db
    .insertInto('registrar')
    .values({ name: `${NAME}registrar-${label}` })
    .returning('id')
    .executeTakeFirstOrThrow()
  const client = await db
    .insertInto('client')
    .values({ legalName: `${NAME}client-${label}` })
    .returning('id')
    .executeTakeFirstOrThrow()
  const row = await db
    .insertInto('domain')
    .values({ name: `${NAME}${label}.example`, idRegistrar: registrar.id, idClient: client.id, expiresOn, priceCents: 0 })
    .returning('id')
    .executeTakeFirstOrThrow()

  return row.id
}

const recorded = async (idDomain: string) =>
  (
    await db
      .selectFrom('domainReminder')
      .select(['expiresOn', 'daysBefore'])
      .where('idDomain', '=', idDomain)
      .orderBy('expiresOn')
      .orderBy('daysBefore', 'desc')
      .execute()
  ).map((row) => `${row.expiresOn} ${row.daysBefore}`)

describe('sendDomainReminders against PostgreSQL', () => {
  it('reports each threshold once for a date, and starts over when the domain is renewed', async () => {
    const soon = await domain('soon', '1100-03-06')
    const later = await domain('later', '1100-03-31')
    await domain('far', '1100-04-01')
    await domain('past', '1100-02-28')
    const mailer = createFakeMailer()

    await expect(sendDomainReminders(db, mailer, NOW)).resolves.toStrictEqual({ outcome: 'sent', domains: 2 })
    expect(mailer.reminders.map((mail) => mail.domains.map((due) => [due.name, due.daysLeft, due.thresholds]))).toStrictEqual([
      [
        [`${NAME}soon.example`, 5, [30, 7]],
        [`${NAME}later.example`, 30, [30]]
      ]
    ])
    expect(await recorded(soon)).toStrictEqual(['1100-03-06 30', '1100-03-06 7'])
    expect(await recorded(later)).toStrictEqual(['1100-03-31 30'])
    await expect(sendDomainReminders(db, mailer, NOW)).resolves.toStrictEqual({ outcome: 'nothing' })

    await db.updateTable('domain').set({ expiresOn: '1100-03-02' }).where('id', '=', soon).execute()
    await expect(sendDomainReminders(db, mailer, NOW)).resolves.toStrictEqual({ outcome: 'sent', domains: 1 })
    expect(await recorded(soon)).toStrictEqual([
      '1100-03-02 30',
      '1100-03-02 7',
      '1100-03-02 1',
      '1100-03-06 30',
      '1100-03-06 7'
    ])
  })

  it('records nothing when the mail is refused, so the next run reports it', async () => {
    const soon = await domain('soon', '1100-03-06')

    await expect(sendDomainReminders(db, createFakeMailer({ reminderFails: true }), NOW)).resolves.toStrictEqual({
      outcome: 'refused',
      domains: 1
    })
    expect(await recorded(soon)).toStrictEqual([])
    await expect(sendDomainReminders(db, createFakeMailer(), NOW)).resolves.toStrictEqual({ outcome: 'sent', domains: 1 })
  })

  it('records the others when a domain is deleted while the mail is being sent', async () => {
    const gone = await domain('gone', '1100-03-05')
    const kept = await domain('kept', '1100-03-06')
    const mailer = createFakeMailer()
    const deletingMailer = {
      ...mailer,
      sendDomainReminder: async (...mail: Parameters<typeof mailer.sendDomainReminder>) => {
        await db.deleteFrom('domain').where('id', '=', gone).execute()

        return mailer.sendDomainReminder(...mail)
      }
    }

    await expect(sendDomainReminders(db, deletingMailer, NOW)).resolves.toStrictEqual({ outcome: 'sent', domains: 2 })
    expect(await recorded(kept)).toStrictEqual(['1100-03-06 30', '1100-03-06 7'])
    await expect(sendDomainReminders(db, mailer, NOW)).resolves.toStrictEqual({ outcome: 'nothing' })
  })
})
