import type { Mailer } from '../../src/mail/mailer.mts'

export interface FakeMailer extends Mailer {
  /** Every mail asked for, in order: `notice` to the old address, `link` to the new one. */
  readonly sent: ({ kind: 'notice'; oldEmail: string; newEmail: string } | { kind: 'link'; newEmail: string; token: string })[]
}

/** A mailer that records what it was asked to send, and refuses the kind of mail a test says it should. */
export function createFakeMailer(options: { noticeFails?: boolean; linkFails?: boolean } = {}): FakeMailer {
  const sent: FakeMailer['sent'] = []

  return {
    sent,
    sendEmailChangeNotice(oldEmail, newEmail) {
      sent.push({ kind: 'notice', oldEmail, newEmail })

      return Promise.resolve(options.noticeFails !== true)
    },
    sendEmailChangeLink(newEmail, token) {
      sent.push({ kind: 'link', newEmail, token })

      return Promise.resolve(options.linkFails !== true)
    }
  }
}
