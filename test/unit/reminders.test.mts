import { describe, expect, it } from 'vitest'

import { domainReminder } from '../../src/mail/messages.mts'
import { dueReminders, NoAdminError, sendDomainReminders } from '../../src/reminders/reminders.mts'
import { createFakeDb } from '../support/fakeDb.mts'
import { createFakeMailer } from '../support/mailer.mts'

/** The domain expiry reminder: which domains are due, what the mail says, and what is recorded, over a fake PostgreSQL and mailer. */
const NOW = Date.parse('2026-12-21T23:30:00.000Z')

const domain = (id: string, expiresOn: string) => ({
  id,
  name: `${id}.example.test`,
  expiresOn,
  autoRenew: false,
  registrarName: 'Made-up Registrar'
})

describe('dueReminders', () => {
  const thresholdsAt = (expiresOn: string) => dueReminders([domain('a', expiresOn)], [], NOW)[0]?.thresholds

  it.each([
    ['31 days before', '2027-01-21', undefined],
    ['30 days before', '2027-01-20', [30]],
    ['8 days before', '2026-12-29', [30]],
    ['7 days before', '2026-12-28', [30, 7]],
    ['2 days before', '2026-12-23', [30, 7]],
    ['1 day before', '2026-12-22', [30, 7, 1]],
    ['on the day', '2026-12-21', [30, 7, 1]]
  ])('%s: answers for every threshold reached', (_label, expiresOn, thresholds) => {
    expect(thresholdsAt(expiresOn)).toStrictEqual(thresholds)
  })

  it('leaves out what was reported for that date, and counts the days from the UTC date', () => {
    const sent = [{ idDomain: 'a', expiresOn: '2026-12-28', daysBefore: 30 }]

    expect(dueReminders([domain('a', '2026-12-28')], sent, NOW)).toStrictEqual([
      { ...domain('a', '2026-12-28'), daysLeft: 7, thresholds: [7] }
    ])
    expect(dueReminders([domain('a', '2027-01-20')], [{ ...sent[0]!, expiresOn: '2027-01-20' }], NOW)).toStrictEqual([])
  })

  it('starts over for a renewed domain, and does not mix two domains up', () => {
    const sent = [
      { idDomain: 'a', expiresOn: '2025-12-28', daysBefore: 30 },
      { idDomain: 'b', expiresOn: '2027-01-10', daysBefore: 30 }
    ]

    expect(dueReminders([domain('a', '2027-01-10'), domain('b', '2027-01-10')], sent, NOW).map((due) => due.id)).toStrictEqual([
      'a'
    ])
  })
})

describe('the reminder mail', () => {
  const due = (name: string, daysLeft: number, autoRenew = false) => ({
    ...domain('a', '2026-12-28'),
    name,
    daysLeft,
    autoRenew,
    thresholds: [7]
  })

  it('lists each domain with its date, the days left, the registrar and whether it renews, in these words', () => {
    expect(
      domainReminder('Made-up Panel', [due('one.example.test', 0), due('two.example.test', 1, true), due('xn--mller-kva.de', 7)])
    ).toStrictEqual({
      subject: 'Made-up Panel: 3 domains expire soon',
      text: [
        '3 domains expire soon:',
        '',
        '- one.example.test: 2026-12-28, today. Registrar: Made-up Registrar.',
        '- two.example.test: 2026-12-28, tomorrow. Registrar: Made-up Registrar. Set to renew automatically.',
        '- müller.de (xn--mller-kva.de): 2026-12-28, in 7 days. Registrar: Made-up Registrar.',
        '',
        'Each domain is reported 30 days, 7 days and 1 day before its date.'
      ].join('\n')
    })
  })

  it('says one domain in the singular', () => {
    expect(domainReminder('P', [due('a.test', 2)]).subject).toBe('P: 1 domain expires soon')
  })
})

describe('sendDomainReminders', () => {
  const ROW = (id: string, expiresOn: string) => ({
    id,
    name: `${id}.example.test`,
    expires_on: expiresOn,
    auto_renew: false,
    registrar_name: 'Made-up Registrar'
  })

  function database(
    options: {
      domains?: Record<string, unknown>[]
      sent?: Record<string, unknown>[]
      admin?: Record<string, unknown>[]
    } = {}
  ) {
    const {
      domains = [ROW('a', '2026-12-28'), ROW('b', '2027-01-20')],
      sent = [],
      admin = [{ email: 'admin@example.test' }]
    } = options

    return createFakeDb({
      rows: (sql) => {
        if (sql.includes('from "qpanel"."domain" ')) return domains
        if (sql.includes('from "qpanel"."domain_reminder"')) return sent

        return sql.includes('from "qpanel"."admin"') ? admin : []
      }
    })
  }

  it('asks for what expires from today to 30 days, mails the admin one list and records it afterwards', async () => {
    const fake = database()
    const mailer = createFakeMailer()

    await expect(sendDomainReminders(fake.db, mailer, NOW)).resolves.toStrictEqual({ outcome: 'sent', domains: 2 })

    expect(mailer.reminders).toStrictEqual([
      {
        to: 'admin@example.test',
        domains: [
          { ...domain('a', '2026-12-28'), daysLeft: 7, thresholds: [30, 7] },
          { ...domain('b', '2027-01-20'), daysLeft: 30, thresholds: [30] }
        ]
      }
    ])
    expect(fake.queries).toStrictEqual([
      {
        sql: 'select "qpanel"."domain"."id", "qpanel"."domain"."name", "qpanel"."domain"."expires_on", "qpanel"."domain"."auto_renew", "qpanel"."registrar"."name" as "registrar_name" from "qpanel"."domain" inner join "qpanel"."registrar" on "qpanel"."registrar"."id" = "qpanel"."domain"."id_registrar" where "qpanel"."domain"."expires_on" >= $1 and "qpanel"."domain"."expires_on" <= $2 order by "qpanel"."domain"."expires_on", "qpanel"."domain"."name"',
        parameters: ['2026-12-21', '2027-01-20']
      },
      {
        sql: 'select "id_domain", "expires_on", "days_before" from "qpanel"."domain_reminder" where "id_domain" in ($1, $2)',
        parameters: ['a', 'b']
      },
      { sql: 'select "email" from "qpanel"."admin"', parameters: [] },
      {
        sql: expect.any(String) as string,
        parameters: ['a', '2026-12-28', 30, 'a', '2026-12-28', 7, 'b', '2027-01-20', 30]
      }
    ])
    // One statement, from the domains that are still there, which it holds.
    expect(fake.queries.at(-1)?.sql.trim().replaceAll(/\s+/g, ' ')).toBe(
      'insert into qpanel.domain_reminder (id_domain, expires_on, days_before) select d.id, r.expires_on, r.days_before from (values ($1::uuid, $2::date, $3::smallint), ($4::uuid, $5::date, $6::smallint), ($7::uuid, $8::date, $9::smallint)) as r (id_domain, expires_on, days_before) join qpanel.domain as d on d.id = r.id_domain for key share of d on conflict do nothing'
    )
  })

  it('records nothing when the mail is refused', async () => {
    const fake = database()

    await expect(sendDomainReminders(fake.db, createFakeMailer({ reminderFails: true }), NOW)).resolves.toStrictEqual({
      outcome: 'refused',
      domains: 2
    })
    expect(fake.statements.some((sql) => sql.trim().startsWith('insert'))).toBe(false)
  })

  it('does nothing more when no domain is close to its date', async () => {
    const fake = database({ domains: [] })
    const mailer = createFakeMailer()

    await expect(sendDomainReminders(fake.db, mailer, NOW)).resolves.toStrictEqual({ outcome: 'nothing' })
    expect(fake.statements).toHaveLength(1)
    expect(mailer.reminders).toStrictEqual([])
  })

  it('sends nothing when all that is due was reported', async () => {
    const fake = database({
      domains: [ROW('a', '2027-01-20')],
      sent: [{ id_domain: 'a', expires_on: '2027-01-20', days_before: 30 }]
    })
    const mailer = createFakeMailer()

    await expect(sendDomainReminders(fake.db, mailer, NOW)).resolves.toStrictEqual({ outcome: 'nothing' })
    expect(fake.statements).toHaveLength(2)
    expect(mailer.reminders).toStrictEqual([])
  })

  it('fails, with nothing recorded, when there is something to send and no admin', async () => {
    const fake = database({ admin: [] })
    const mailer = createFakeMailer()

    await expect(sendDomainReminders(fake.db, mailer, NOW)).rejects.toStrictEqual(new NoAdminError())
    expect(new NoAdminError()).toMatchObject({
      name: 'NoAdminError',
      message: 'No admin account: the first-run setup has not been done.'
    })
    expect(mailer.reminders).toStrictEqual([])
    expect(fake.statements.some((sql) => sql.trim().startsWith('insert'))).toBe(false)
  })
})
