import { EMAIL_CHANGE_TTL_SECONDS } from '@thedoctorweb_agency/qpanel-common/session/oneShotTokens'

/** What a mail says: a subject and a plain-text body. HTML is not worth its escaping for two short mails. */
export interface MailContent {
  readonly subject: string
  readonly text: string
}

/** How long a pending email change lives, in the words of a mail (ADR-009: 24 hours). */
const VALID_FOR = `${String(EMAIL_CHANGE_TTL_SECONDS / 3600)} hours`

/**
 * The notice to the **old** address: someone signed in asked to change it, nothing has changed yet, and no link, so this mail
 * confirms nothing by itself. If it was not the admin, the sessions that asked are the ones to end, and a password change does.
 */
export function emailChangeNotice(platformName: string, newEmail: string): MailContent {
  return {
    subject: `${platformName}: a change of your email address was requested`,
    text: [
      `Someone signed in to ${platformName} asked to change the email address of this account to ${newEmail}.`,
      '',
      `The change takes effect only when the link sent to that address is opened, within ${VALID_FOR}. Until then nothing has changed, and you keep signing in with this address.`,
      '',
      'If this was not you, change your password now: whoever asked is signed in to your account.'
    ].join('\n')
  }
}

/**
 * The mail to the **new** address, with the link that confirms the change. The token is the link's `token` parameter and
 * appears nowhere else.
 */
export function emailChangeLink(platformName: string, appOrigin: string, token: string): MailContent {
  return {
    subject: `${platformName}: confirm your new email address`,
    text: [
      `Open this link within ${VALID_FOR} to make this address the one you sign in to ${platformName} with:`,
      '',
      `${appOrigin}/confirm-email?token=${token}`,
      '',
      'Confirming ends every session of the account, so you will have to sign in again.',
      '',
      'If you did not ask for this, ignore this message: nothing changes unless the link is opened.'
    ].join('\n')
  }
}
