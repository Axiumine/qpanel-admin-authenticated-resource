import { describe, expect, it } from 'vitest'

import { AppError } from '../../src/errors/appError.mts'
import {
  checkKind,
  readSshEndpoint,
  readSshKeyCreate,
  readSshKeyUpdate,
  readSshUserCreate,
  readSshUserUpdate,
  type SshKeyCreateInput,
  type SshKeyFieldsInput,
  type SshUserFieldsInput
} from '../../src/modules/ssh/input.mts'

const ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'
const FAKE = 'an-obviously-made-up-secret'
const PUBLIC_KEY = 'ssh-ed25519 AAAAmadeup+/09== a comment, with spaces'
const CERTIFICATE = 'sk-ssh-ed25519-cert-v01@openssh.com AAAAmadeup'

/** The code of the `AppError` `read` throws. */
function codeOf(read: () => unknown): string {
  try {
    read()
  } catch (error) {
    expect(error).toBeInstanceOf(AppError)

    return (error as AppError).code
  }

  throw new Error('nothing was refused')
}

const ports = (count: number) => Array.from({ length: count }, (_, index) => ({ port: index + 1, protocol: 'tcp' as const }))
const endpoint = (input: Record<string, unknown> = {}) => readSshEndpoint({ host: 'web1', ...input })

describe('readSshEndpoint', () => {
  it('fills in what is left out', () => {
    expect(endpoint()).toStrictEqual({
      host: 'web1',
      port: 22,
      knockSequence: [],
      knockCloseSequence: [],
      knockDelayMs: null,
      knockOpenSeconds: null,
      idJumpUser: null
    })
  })

  it('reads a null as left out', () => {
    expect(
      endpoint({
        port: null,
        knockSequence: null,
        knockCloseSequence: null,
        knockDelayMs: null,
        knockOpenSeconds: null,
        idJumpUser: null
      })
    ).toStrictEqual(endpoint())
  })

  it('takes every field at its bounds, and stores the ports as text in their order', () => {
    const input = {
      host: ' DB.Lan ',
      port: 65_535,
      knockSequence: [
        { port: 65_535, protocol: 'udp' },
        { port: 1, protocol: 'tcp' }
      ],
      knockCloseSequence: ports(16),
      knockDelayMs: 60_000,
      knockOpenSeconds: 86_400,
      idJumpUser: ID
    }

    expect(endpoint(input)).toStrictEqual({
      host: 'db.lan',
      port: 65_535,
      knockSequence: ['65535/udp', '1/tcp'],
      knockCloseSequence: Array.from({ length: 16 }, (_, index) => `${index + 1}/tcp`),
      knockDelayMs: 60_000,
      knockOpenSeconds: 86_400,
      idJumpUser: ID
    })
    expect(endpoint({ port: 1, knockSequence: ports(16), knockDelayMs: 0, knockOpenSeconds: 1 })).toMatchObject({
      port: 1,
      knockDelayMs: 0,
      knockOpenSeconds: 1
    })
  })

  it.each([
    ['a host that is no host', { host: 'a b' }],
    ['port 0', { port: 0 }],
    ['port 65536', { port: 65_536 }],
    ['17 knock ports', { knockSequence: ports(17) }],
    ['17 closing ports', { knockSequence: ports(1), knockCloseSequence: ports(17) }],
    ['knock port 0', { knockSequence: [{ port: 0, protocol: 'tcp' }] }],
    ['a bad second knock port', { knockSequence: [...ports(1), { port: 65_536, protocol: 'tcp' }] }],
    ['a bad closing port', { knockSequence: ports(1), knockCloseSequence: [{ port: 0, protocol: 'tcp' }] }],
    ['a pause of -1', { knockSequence: ports(1), knockDelayMs: -1 }],
    ['a pause of 60001', { knockSequence: ports(1), knockDelayMs: 60_001 }],
    ['an open time of 0', { knockSequence: ports(1), knockOpenSeconds: 0 }],
    ['an open time of 86401', { knockSequence: ports(1), knockOpenSeconds: 86_401 }],
    ['a closing sequence with no knock', { knockCloseSequence: ports(1) }],
    ['a pause with no knock', { knockDelayMs: 0 }],
    ['an open time with no knock', { knockOpenSeconds: 1 }],
    ['a jump user that is no id', { idJumpUser: 'x' }]
  ])('refuses %s', (_label, input) => {
    expect(codeOf(() => endpoint(input))).toBe('BAD_USER_INPUT')
  })
})

const user = (input: Record<string, unknown> = {}) =>
  readSshUserCreate({ idServer: ID, username: 'ada', logins: [['password']], ...input })

describe('readSshUserCreate', () => {
  it('reads the least a user is', () => {
    expect(user()).toStrictEqual({
      values: { username: 'ada', logins: ['password'] },
      secrets: { password: undefined, otp: undefined },
      keys: []
    })
  })

  it('reads every field, the ways to log in as text, and takes a null as none', () => {
    expect(
      user({
        username: ' ada@corp ',
        logins: [['publickey', 'keyboard-interactive'], ['password']],
        password: ` ${FAKE} `,
        otp: FAKE,
        notes: ' n ',
        keys: [{ kind: 'key', label: ' a ' }]
      })
    ).toStrictEqual({
      values: { username: 'ada@corp', logins: ['publickey,keyboard-interactive', 'password'], notes: 'n' },
      secrets: { password: ` ${FAKE} `, otp: FAKE },
      keys: [{ values: { label: 'a', kind: 'key' }, secrets: { privateKey: undefined, passphrase: undefined, pin: undefined } }]
    })
    expect(user({ password: null, otp: null, notes: null, keys: null })).toMatchObject({
      values: { notes: null },
      secrets: { password: undefined, otp: undefined },
      keys: []
    })
  })

  it('takes 16 keys', () => {
    const keys = Array.from({ length: 16 }, (_, index) => ({ kind: 'key', label: `k${index}` }))

    expect(user({ keys }).keys).toHaveLength(16)
    expect(codeOf(() => user({ keys: [...keys, { kind: 'key', label: 'one more' }] }))).toBe('BAD_USER_INPUT')
  })

  it.each([
    ['a blank name', { username: '  ' }],
    ['a name with a space', { username: 'a b' }],
    ['no way to log in', { logins: [] }],
    ['an unknown order of nothing', { logins: [[]] }],
    ['five steps', { logins: [['publickey', 'publickey', 'publickey', 'publickey', 'publickey']] }],
    ['an empty password', { password: '' }],
    ['an empty one-time secret', { otp: '' }],
    ['a blank key label', { keys: [{ kind: 'key', label: ' ' }] }]
  ])('refuses %s', (_label, input) => {
    expect(codeOf(() => user(input))).toBe('BAD_USER_INPUT')
  })
})

describe('readSshUserUpdate', () => {
  it('writes nothing for an empty patch', () => {
    expect(readSshUserUpdate({})).toStrictEqual({ values: {}, secrets: { password: undefined, otp: undefined } })
  })

  it('reads what it names, and a null secret as a removal', () => {
    expect(readSshUserUpdate({ username: 'b', logins: [['publickey']], notes: 'x', password: FAKE, otp: null })).toStrictEqual({
      values: { username: 'b', logins: ['publickey'], notes: 'x' },
      secrets: { password: FAKE, otp: null }
    })
    expect(readSshUserUpdate({ password: null, otp: FAKE }).secrets).toStrictEqual({ password: null, otp: FAKE })
  })

  it.each<[string, SshUserFieldsInput]>([
    ['a null name', { username: null }],
    ['null ways', { logins: null }],
    ['no way', { logins: [] }],
    ['an empty password', { password: '' }],
    ['an empty one-time secret', { otp: '' }]
  ])('refuses %s', (_label, input) => {
    expect(codeOf(() => readSshUserUpdate(input))).toBe('BAD_USER_INPUT')
  })
})

const key = (input: Partial<SshKeyCreateInput> = {}) => readSshKeyCreate({ kind: 'key', label: 'a', ...input })

describe('readSshKeyCreate', () => {
  it('reads the texts of a certified key, trimmed', () => {
    expect(
      key({
        kind: 'certificate',
        publicKey: ` ${PUBLIC_KEY} `,
        certificate: `${CERTIFICATE}\n`,
        location: ' C:\\keys\\my key '
      }).values
    ).toStrictEqual({
      label: 'a',
      publicKey: PUBLIC_KEY,
      certificate: CERTIFICATE,
      location: 'C:\\keys\\my key',
      kind: 'certificate'
    })
  })

  it('reads a blank or null text as none', () => {
    expect(key({ publicKey: '  ', certificate: null, location: '' }).values).toStrictEqual({
      label: 'a',
      publicKey: null,
      certificate: null,
      location: null,
      kind: 'key'
    })
  })

  it('reads the secrets of a security key, a private key with LF ends and a final one', () => {
    expect(key({ kind: 'security_key', privateKey: 'a\r\nb\r\n', passphrase: ' p ', pin: '0000' }).secrets).toStrictEqual({
      privateKey: 'a\nb\n',
      passphrase: ' p ',
      pin: '0000'
    })
    expect(key({ privateKey: ' a\nb' }).secrets.privateKey).toBe(' a\nb\n')
  })

  it('takes every length at its cap', () => {
    const line = `ssh-ed25519 ${'A'.repeat(16_384 - 'ssh-ed25519 '.length)}`

    expect(key({ label: 'l'.repeat(100), publicKey: line, location: 'p'.repeat(512) }).values.publicKey).toBe(line)
    expect(key({ privateKey: 'k'.repeat(65_535) }).secrets.privateKey).toHaveLength(65_536)
  })

  it.each<[string, Partial<SshKeyCreateInput>]>([
    ['a label over 100', { label: 'l'.repeat(101) }],
    ['a public key over its cap', { publicKey: `ssh-ed25519 ${'A'.repeat(16_373)}` }],
    ['a public key of one word', { publicKey: 'ssh-ed25519' }],
    ['a private key as the public one', { publicKey: '-----BEGIN MADE UP-----' }],
    ['two lines', { publicKey: 'ssh-ed25519 AAAA\nssh-ed25519 BBBB' }],
    ['a comment with a control character', { publicKey: 'ssh-ed25519 AAAA a\tb' }],
    ['text before the type', { publicKey: 'restrict,pty ssh-ed25519 AAAA' }],
    ['base64 with another character', { publicKey: 'ssh-ed25519 AAAAA-A' }],
    ['base64 that opens no key', { publicKey: 'ssh-ed25519 BBBBAAAA' }],
    ['a type that opens with a dash', { publicKey: '-ssh AAAA' }],
    ['a private key flattened into one line', { publicKey: '---- BEGIN MADE UP ---- bWFkZSB1cA== ---- END ----' }],
    ['three padding signs', { publicKey: 'ssh-ed25519 AAAA===' }],
    ['a certificate that is a plain key', { kind: 'certificate', certificate: PUBLIC_KEY }],
    ['a certificate with the mark in its comment', { kind: 'certificate', certificate: `ssh-ed25519 AAAA ${CERTIFICATE}` }],
    ['a certificate that is no key line', { kind: 'certificate', certificate: 'x-cert-v01@openssh.com ' }],
    ['a certificate on a plain key', { certificate: CERTIFICATE }],
    ['a certificate on a security key', { kind: 'security_key', certificate: CERTIFICATE }],
    ['a PIN on a plain key', { pin: '1' }],
    ['a PIN on a certified key', { kind: 'certificate', pin: '1' }],
    ['a location over 512', { location: 'p'.repeat(513) }],
    ['a location that reads as an option', { location: '-oProxyCommand=x' }],
    ['a location starting with a quote', { location: '"a' }],
    ['a location with a quote', { location: 'a"b' }],
    ['a location of two lines', { location: 'a\nb' }],
    ['a location with a delete character', { location: 'a\u007fb' }],
    ['a blank private key', { privateKey: ' \n ' }],
    ['a private key over its cap', { privateKey: 'k'.repeat(65_536) }],
    ['an empty passphrase', { passphrase: '' }],
    ['an empty PIN', { kind: 'security_key', pin: '' }]
  ])('refuses %s', (_label, input) => {
    expect(codeOf(() => key(input))).toBe('BAD_USER_INPUT')
  })
})

describe('readSshKeyUpdate', () => {
  it('writes nothing for an empty patch', () => {
    expect(readSshKeyUpdate({})).toStrictEqual({
      values: {},
      secrets: { privateKey: undefined, passphrase: undefined, pin: undefined }
    })
  })

  it('reads what it names, and a null secret as a removal', () => {
    expect(
      readSshKeyUpdate({
        label: ' b ',
        publicKey: PUBLIC_KEY,
        certificate: CERTIFICATE,
        location: 'x',
        privateKey: 'k',
        passphrase: FAKE,
        pin: FAKE
      })
    ).toStrictEqual({
      values: { label: 'b', publicKey: PUBLIC_KEY, certificate: CERTIFICATE, location: 'x' },
      secrets: { privateKey: 'k\n', passphrase: FAKE, pin: FAKE }
    })
    expect(readSshKeyUpdate({ privateKey: null, passphrase: null, pin: null }).secrets).toStrictEqual({
      privateKey: null,
      passphrase: null,
      pin: null
    })
  })

  it.each<[string, SshKeyFieldsInput]>([
    ['a null label', { label: null }],
    ['a blank private key', { privateKey: '' }],
    ['an empty passphrase', { passphrase: '' }],
    ['an empty PIN', { pin: '' }]
  ])('refuses %s', (_label, input) => {
    expect(codeOf(() => readSshKeyUpdate(input))).toBe('BAD_USER_INPUT')
  })
})

describe('checkKind', () => {
  const none = { privateKey: undefined, passphrase: undefined, pin: undefined }

  it('lets a certificate on a certified key and a PIN on a security key', () => {
    expect(() => checkKind('certificate', { certificate: CERTIFICATE }, none)).not.toThrow()
    expect(() => checkKind('security_key', {}, { ...none, pin: '1' })).not.toThrow()
    expect(() => checkKind('key', { certificate: null }, { ...none, pin: null })).not.toThrow()
    expect(() => checkKind('key', {}, none)).not.toThrow()
  })

  it.each([
    ['key', { certificate: CERTIFICATE }, none],
    ['security_key', { certificate: CERTIFICATE }, none],
    ['key', {}, { ...none, pin: '1' }],
    ['certificate', {}, { ...none, pin: '1' }]
  ] as const)('refuses what a %s cannot have', (kind, values, secrets) => {
    expect(codeOf(() => checkKind(kind, values, secrets))).toBe('BAD_USER_INPUT')
  })
})
