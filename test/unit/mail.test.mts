import { afterEach, describe, expect, it, vi } from 'vitest'

import { createMailSender } from '../../src/mail/createSender.mts'
import { createMailer, MailSendError, type SendMail } from '../../src/mail/mailer.mts'
import { domainReminder, emailChangeLink, emailChangeNotice } from '../../src/mail/messages.mts'

const TOKEN = 'made-up-token-of-a-mail-test-0123456789ABCDE'
const OPTIONS = { from: 'noreply@example.test', platformName: 'Made-up Panel', appOrigin: 'https://panel.example.test' }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('emailChangeNotice', () => {
  const notice = emailChangeNotice('Made-up Panel', 'new.address@example.test')

  it('says who asked for what, in the product name, in these exact words', () => {
    expect(notice.subject).toBe('Made-up Panel: a change of your email address was requested')
    expect(notice.text).toBe(
      [
        'Someone signed in to Made-up Panel asked to change the email address of this account to new.address@example.test.',
        '',
        'The change takes effect only when the link sent to that address is opened, within 24 hours. Until then nothing has changed, and you keep signing in with this address.',
        '',
        'If this was not you, change your password now: whoever asked is signed in to your account.'
      ].join('\n')
    )
  })

  it('carries no link and no token: it confirms nothing by itself', () => {
    expect(notice.text).not.toMatch(/https?:|confirm-email|token/iu)
  })

  it('says the change waits for the link, for 24 hours, and what to do if it was not the admin', () => {
    expect(notice.text).toContain('within 24 hours')
    expect(notice.text).toContain('Until then nothing has changed')
    expect(notice.text).toContain('If this was not you, change your password now')
  })
})

describe('emailChangeLink', () => {
  const link = emailChangeLink('Made-up Panel', 'https://panel.example.test', TOKEN)

  it('says, in these exact words, what the link does and what to do without it', () => {
    expect(link.text).toBe(
      [
        'Open this link within 24 hours to make this address the one you sign in to Made-up Panel with:',
        '',
        `https://panel.example.test/confirm-email?token=${TOKEN}`,
        '',
        'Confirming ends every session of the account, so you will have to sign in again.',
        '',
        'If you did not ask for this, ignore this message: nothing changes unless the link is opened.'
      ].join('\n')
    )
  })

  it('puts the link on the origin of the app, with the token as its one parameter', () => {
    expect(link.subject).toBe('Made-up Panel: confirm your new email address')
    expect(link.text).toContain(`\nhttps://panel.example.test/confirm-email?token=${TOKEN}\n`)
    expect(link.text.match(new RegExp(TOKEN, 'gu'))).toHaveLength(1)
  })

  it('says the link lives 24 hours, ends every session, and may be ignored', () => {
    expect(link.text).toContain('within 24 hours')
    expect(link.text).toContain('Confirming ends every session of the account')
    expect(link.text).toContain('If you did not ask for this, ignore this message')
  })
})

describe('createMailer', () => {
  function mailer(send: SendMail) {
    const reported: unknown[] = []

    return { reported, mailer: createMailer({ ...OPTIONS, send, report: (error) => reported.push(error) }) }
  }

  it('sends the notice from the configured sender, in the product name, to the old address', async () => {
    const send = vi.fn<SendMail>(() => Promise.resolve({ ok: true }))
    const { mailer: sut, reported } = mailer(send)

    await expect(sut.sendEmailChangeNotice('admin@example.test', 'new.address@example.test')).resolves.toBe(true)

    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]?.[0]).toEqual({
      from: 'noreply@example.test',
      fromName: 'Made-up Panel',
      to: 'admin@example.test',
      ...emailChangeNotice('Made-up Panel', 'new.address@example.test')
    })
    expect(reported).toEqual([])
  })

  it('sends the link to the new address, on the configured origin', async () => {
    const send = vi.fn<SendMail>(() => Promise.resolve({ ok: true }))
    const { mailer: sut } = mailer(send)

    await expect(sut.sendEmailChangeLink('new.address@example.test', TOKEN)).resolves.toBe(true)

    expect(send.mock.calls[0]?.[0]).toEqual({
      from: 'noreply@example.test',
      fromName: 'Made-up Panel',
      to: 'new.address@example.test',
      ...emailChangeLink('Made-up Panel', 'https://panel.example.test', TOKEN)
    })
  })

  it('answers false and reports a MailSendError with the code, when SocketLabs refuses', async () => {
    const { mailer: sut, reported } = mailer(() => Promise.resolve({ ok: false, code: 'InvalidAuthentication' }))

    await expect(sut.sendEmailChangeNotice('admin@example.test', 'new.address@example.test')).resolves.toBe(false)

    expect(reported).toHaveLength(1)
    expect(reported[0]).toBeInstanceOf(MailSendError)
    expect(reported[0]).toMatchObject({
      name: 'MailSendError',
      code: 'InvalidAuthentication',
      message: 'The mail was not accepted'
    })
  })

  it('answers false and reports what the send threw, when it rejects', async () => {
    const failure = new Error('socket hang up')
    const { mailer: sut, reported } = mailer(() => Promise.reject(failure))

    await expect(sut.sendEmailChangeLink('new.address@example.test', TOKEN)).resolves.toBe(false)

    expect(reported).toEqual([failure])
  })

  it('never puts an address or the token in what it reports', async () => {
    const { mailer: sut, reported } = mailer(() => Promise.resolve({ ok: false, code: 'Timeout' }))

    await sut.sendEmailChangeLink('new.address@example.test', TOKEN)

    expect(JSON.stringify(reported[0])).not.toMatch(/example\.test|made-up-token/u)
    expect((reported[0] as Error).message).not.toMatch(/example\.test|made-up-token/u)
  })
})

describe('createMailSender', () => {
  function stubFetch(answer: unknown, status = 200): ReturnType<typeof vi.fn> {
    const stub = vi.fn(() => Promise.resolve(new Response(JSON.stringify(answer), { status })))

    vi.stubGlobal('fetch', stub)

    return stub
  }

  const MESSAGE = { from: 'noreply@example.test', to: 'admin@example.test', subject: 'A subject', text: 'A body' }

  it('posts to the SocketLabs Injection API with the server id and the API key it was given', async () => {
    const stub = stubFetch({ ErrorCode: 'Success' })
    const send = createMailSender({ serverId: 12345, apiKey: 'x-made-up-socketlabs-api-key' })

    await expect(send(MESSAGE)).resolves.toEqual({ ok: true })

    expect(stub).toHaveBeenCalledTimes(1)

    const [url, init] = stub.mock.calls[0] as unknown as [string, { method: string; body: string }]
    const body = JSON.parse(init.body) as { serverId: number; apiKey: string; messages: { subject: string; textBody: string }[] }

    expect(url).toBe('https://inject.socketlabs.com/api/v1/email')
    expect(init.method).toBe('POST')
    expect(body.serverId).toBe(12345)
    expect(body.apiKey).toBe('x-made-up-socketlabs-api-key')
    expect(body.messages).toMatchObject([{ subject: 'A subject', textBody: 'A body' }])
  })

  it('answers the SocketLabs result name when it refuses, and quotes nothing else', async () => {
    stubFetch({ ErrorCode: 'InvalidAuthentication' })

    await expect(createMailSender({ serverId: 1, apiKey: 'x-made-up-socketlabs-api-key' })(MESSAGE)).resolves.toEqual({
      ok: false,
      code: 'InvalidAuthentication'
    })
  })
})

describe('sendDomainReminder', () => {
  it('sends the reminder of the domains to the address it is given', async () => {
    const send = vi.fn<SendMail>(() => Promise.resolve({ ok: true }))
    const sut = createMailer({ ...OPTIONS, send, report: () => {} })
    const domains = [
      {
        id: 'a',
        name: 'made-up.example.test',
        expiresOn: '2026-12-28',
        autoRenew: false,
        registrarName: 'Made-up Registrar',
        daysLeft: 7,
        thresholds: [7]
      }
    ]

    await expect(sut.sendDomainReminder('admin@example.test', domains)).resolves.toBe(true)

    const { subject, text } = domainReminder('Made-up Panel', domains)

    expect(send).toHaveBeenCalledWith({
      from: 'noreply@example.test',
      fromName: 'Made-up Panel',
      to: 'admin@example.test',
      subject,
      text
    })
  })
})
