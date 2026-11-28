import { createSocketLabsSender } from '@axiumine/koa-utils/email/createSocketLabsSender'

import type { MailConfig } from '../config.mts'
import type { SendMail } from './mailer.mts'

/**
 * The SocketLabs sender of the service: `@axiumine/koa-utils`' env-free `createSocketLabsSender`, which posts to the SocketLabs
 * Injection API with `fetch` and reads no environment variable. ⚠️ **No `onError`**: it receives the raw rejection, which can hold the
 * recipients and a transaction receipt, and the one thing worth knowing of it (SocketLabs' result name) is already in the result.
 */
export function createMailSender(mail: Pick<MailConfig, 'serverId' | 'apiKey'>): SendMail {
  return createSocketLabsSender({ serverId: mail.serverId, apiKey: mail.apiKey })
}
