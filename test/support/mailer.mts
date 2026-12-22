import type { Mailer } from '../../src/mail/mailer.mts'

export interface FakeMailer extends Mailer {
  /** Every domain reminder asked for, in order. */
  readonly reminders: { to: string; domains: Parameters<Mailer['sendDomainReminder']>[1] }[]
  /** Every mail asked for, in order: `notice` to the old address, `link` to the new one. */
  readonly sent: ({ kind: 'notice'; oldEmail: string; newEmail: string } | { kind: 'link'; newEmail: string; token: string })[]
}

/** A mailer that records what it was asked to send, and refuses the kind of mail a test says it should. */
export function createFakeMailer(
  options: { noticeFails?: boolean; linkFails?: boolean; reminderFails?: boolean } = {}
): FakeMailer {
  const sent: FakeMailer['sent'] = []
  const reminders: FakeMailer['reminders'] = []

  return {
    sent,
    reminders,
    sendEmailChangeNotice(oldEmail, newEmail) {
      sent.push({ kind: 'notice', oldEmail, newEmail })

      return Promise.resolve(options.noticeFails !== true)
    },
    sendEmailChangeLink(newEmail, token) {
      sent.push({ kind: 'link', newEmail, token })

      return Promise.resolve(options.linkFails !== true)
    },
    sendDomainReminder(to, domains) {
      reminders.push({ to, domains })

      return Promise.resolve(options.reminderFails !== true)
    }
  }
}
