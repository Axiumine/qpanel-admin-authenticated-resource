import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'

import { daysUntil, utcDate, utcDateAfter } from '../input/date.mts'
import type { Mailer } from '../mail/mailer.mts'

/** The days before an expiry at which a domain is reported, once each. */
export const REMINDER_DAYS = [30, 7, 1] as const

/** A domain close to its expiry date, as the reminder lists it. */
export interface ExpiringDomain {
  readonly id: string
  /** The A-label, as it is stored. */
  readonly name: string
  readonly expiresOn: string
  readonly autoRenew: boolean
  readonly registrarName: string
}

/** One domain to report, with the thresholds this report answers for. */
export interface DueDomain extends ExpiringDomain {
  readonly daysLeft: number
  readonly thresholds: readonly number[]
}

/** A reminder already sent: `domain_reminder`'s key. */
export interface SentReminder {
  readonly idDomain: string
  readonly expiresOn: string
  readonly daysBefore: number
}

/**
 * The domains not yet reported for a threshold they have reached. A domain first seen 5 days before its date answers for 30 and
 * for 7 in one line, so the next run does not report it again for the 30 it has passed. A renewed domain has another date, and
 * starts over.
 */
export function dueReminders(domains: readonly ExpiringDomain[], sent: readonly SentReminder[], now: number): DueDomain[] {
  const reported = new Set(sent.map((row) => `${row.idDomain} ${row.expiresOn} ${String(row.daysBefore)}`))

  return domains.flatMap((domain) => {
    const daysLeft = daysUntil(domain.expiresOn, now)
    const thresholds = REMINDER_DAYS.filter(
      (days) => daysLeft <= days && !reported.has(`${domain.id} ${domain.expiresOn} ${String(days)}`)
    )

    return thresholds.length === 0 ? [] : [{ ...domain, daysLeft, thresholds }]
  })
}

/** The domains that expire from today (UTC) to 30 days from now, the soonest first. One that has expired is not among them. */
async function expiringDomains(db: Kysely<Database>, now: number): Promise<ExpiringDomain[]> {
  return await db
    .selectFrom('domain')
    .innerJoin('registrar', 'registrar.id', 'domain.idRegistrar')
    .select(['domain.id', 'domain.name', 'domain.expiresOn', 'domain.autoRenew', 'registrar.name as registrarName'])
    .where('domain.expiresOn', '>=', utcDate(now))
    .where('domain.expiresOn', '<=', utcDateAfter(now, REMINDER_DAYS[0]))
    .orderBy('domain.expiresOn')
    .orderBy('domain.name')
    .execute()
}

/** There is something to send and nobody to send it to: the `admin` row is not there. */
export class NoAdminError extends Error {
  constructor() {
    super('No admin account: the first-run setup has not been done.')
    this.name = 'NoAdminError'
  }
}

export type ReminderResult =
  | { readonly outcome: 'nothing' }
  | { readonly outcome: 'sent'; readonly domains: number }
  | { readonly outcome: 'refused'; readonly domains: number }

/**
 * Mails the admin one list of the domains due, and records them in `domain_reminder` **only after the mail was accepted**: a
 * refused mail leaves nothing behind, so the next run sends it again. A record that cannot be written after an accepted mail
 * means one mail too many the next day, never one too few.
 */
export async function sendDomainReminders(db: Kysely<Database>, mailer: Mailer, now: number): Promise<ReminderResult> {
  const domains = await expiringDomains(db, now)

  // `in ()` is not SQL.
  if (domains.length === 0) return { outcome: 'nothing' }

  const sent = await db
    .selectFrom('domainReminder')
    .select(['idDomain', 'expiresOn', 'daysBefore'])
    .where(
      'idDomain',
      'in',
      domains.map((domain) => domain.id)
    )
    .execute()
  const due = dueReminders(domains, sent, now)

  if (due.length === 0) return { outcome: 'nothing' }

  const admin = await db.selectFrom('admin').select('email').executeTakeFirst()

  if (admin === undefined) throw new NoAdminError()

  if (!(await mailer.sendDomainReminder(admin.email, due))) return { outcome: 'refused', domains: due.length }

  await db
    .insertInto('domainReminder')
    .values(
      due.flatMap((domain) =>
        domain.thresholds.map((daysBefore) => ({ idDomain: domain.id, expiresOn: domain.expiresOn, daysBefore }))
      )
    )
    // Another run of the same day has written it: it is recorded, which is all that is asked.
    .onConflict((conflict) => conflict.doNothing())
    .execute()

  return { outcome: 'sent', domains: due.length }
}
