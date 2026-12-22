import type { ISocketLabsMessage } from '@axiumine/koa-utils/email/ISocketLabsMessage'
import type { ISocketLabsSendResult } from '@axiumine/koa-utils/email/ISocketLabsSendResult'

import type { ErrorReporter } from '../errors/report.mts'
import type { DueDomain } from '../reminders/reminders.mts'
import { domainReminder, emailChangeLink, emailChangeNotice, type MailContent } from './messages.mts'

/** Sends one mail: `createSocketLabsSender`'s function. It resolves to `{ ok: false, code }` for a refusal and rejects only for a bug. */
export type SendMail = (message: ISocketLabsMessage) => Promise<ISocketLabsSendResult>

/**
 * A mail SocketLabs refused. Only the result's name travels (`Timeout`, `InvalidAuthentication`, ...): the error is reported, and a
 * report prints a name and a code and never a message, so nothing of the recipient or the receipt can reach a log.
 */
export class MailSendError extends Error {
  readonly code: string

  constructor(code: string) {
    super('The mail was not accepted')
    this.name = 'MailSendError'
    this.code = code
  }
}

/** The two mails of an email change and the daily domain reminder. Each answers `true` when SocketLabs accepted it and `false` when it did not (and reports why). */
export interface Mailer {
  /** To the old address: a change was requested. No link. */
  sendEmailChangeNotice(oldEmail: string, newEmail: string): Promise<boolean>
  /** To the new address: the link that confirms it. ⚠️ `token` is a credential: it goes into the mail and nowhere else. */
  sendEmailChangeLink(newEmail: string, token: string): Promise<boolean>
  /** To the admin: the domains close to their expiry date. */
  sendDomainReminder(to: string, domains: readonly DueDomain[]): Promise<boolean>
}

export interface MailerOptions {
  readonly send: SendMail
  readonly report: ErrorReporter
  /** The sender address (`EMAIL_FROM`). */
  readonly from: string
  /** The product name, in the sender's name and in the texts. */
  readonly platformName: string
  /** The origin of the SPA, which the confirmation link is built on. */
  readonly appOrigin: string
}

/**
 * The mailer over a send function. A failed send is reported (a `MailSendError` with SocketLabs' code, or whatever the send threw:
 * the reporter writes its name and code only) and answered as `false`, never thrown: the caller decides what a failed mail means.
 */
export function createMailer(options: MailerOptions): Mailer {
  async function deliver(to: string, content: MailContent): Promise<boolean> {
    let result: ISocketLabsSendResult

    try {
      result = await options.send({
        from: options.from,
        fromName: options.platformName,
        to,
        subject: content.subject,
        text: content.text
      })
    } catch (error) {
      options.report(error)

      return false
    }

    if (result.ok) return true

    options.report(new MailSendError(result.code))

    return false
  }

  return {
    sendEmailChangeNotice: (oldEmail, newEmail) => deliver(oldEmail, emailChangeNotice(options.platformName, newEmail)),
    sendEmailChangeLink: (newEmail, token) => deliver(newEmail, emailChangeLink(options.platformName, options.appOrigin, token)),
    sendDomainReminder: (to, domains) => deliver(to, domainReminder(options.platformName, domains))
  }
}
