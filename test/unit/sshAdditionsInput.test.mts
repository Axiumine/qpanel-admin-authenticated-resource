import { describe, expect, it } from 'vitest'

import {
  readHostKey,
  readIdentityIds,
  readSshAddresses,
  SSH_ADDRESS_LABEL_MAX,
  SSH_ADDRESSES_MAX,
  SSH_HOST_KEY_MAX,
  SSH_IDENTITIES_PER_USER_MAX
} from '../../src/modules/ssh/input.mts'

/** A base64 that opens, as a key does, with the length and the name of `type`. */
function blob(type: string, rest = 3): string {
  const length = Buffer.alloc(4)

  length.writeUInt32BE(type.length)

  return Buffer.concat([length, Buffer.from(type), Buffer.alloc(rest, 7)]).toString('base64')
}

const uuid = (index: number) => `0190aaaa-bbbb-7ccc-8ddd-${String(index).padStart(12, 'a')}`

describe('readHostKey', () => {
  it.each(['ssh-ed25519', 'ssh-rsa', 'ecdsa-sha2-nistp256', 'sk-ssh-ed25519@openssh.com'])('keeps a %s line', (type) => {
    expect(readHostKey(`${type} ${blob(type)}`)).toBe(`${type} ${blob(type)}`)
  })

  it('drops the comment and the space around the line', () => {
    expect(readHostKey(`\n ssh-rsa ${blob('ssh-rsa')} root@web1 2026 \n`)).toBe(`ssh-rsa ${blob('ssh-rsa')}`)
  })

  it.each([
    ['nothing', ''],
    ['a type alone', 'ssh-rsa'],
    ['a host before the key, as ssh-keyscan prints it', `web1 ssh-rsa ${blob('ssh-rsa')}`],
    ['two lines', `ssh-rsa ${blob('ssh-rsa')}\nssh-rsa ${blob('ssh-rsa')}`],
    ['another type than the key holds', `ssh-ed25519 ${blob('ssh-rsa')}`],
    ['base64 without its padding', `ssh-rsa ${blob('ssh-rsa').replace(/=+$/u, '')}`],
    ['a key too short to name a type', 'ssh-rsa AAAA'],
    ['a private key', '-----BEGIN MADE UP-----']
  ])('refuses %s', (_label, line) => {
    expect(() => readHostKey(line)).toThrow('Invalid input')
  })

  it('takes a key of at most 2048 characters, the comment not counted', () => {
    const line = (rest: number) => `ssh-rsa ${blob('ssh-rsa', rest)}`
    // 'ssh-rsa ' is 8 characters and the base64 grows in fours, so 8 + 2040 is the longest that fits.
    const longest = line((2040 / 4) * 3 - 4 - 'ssh-rsa'.length)

    expect(longest).toHaveLength(SSH_HOST_KEY_MAX)
    expect(readHostKey(`${longest} ${'c'.repeat(200)}`)).toBe(longest)
    expect(() => readHostKey(line((2040 / 4) * 3 - 3 - 'ssh-rsa'.length))).toThrow('Invalid input')
  })
})

describe('readSshAddresses', () => {
  const address = (label: string) => ({ label, host: 'web1' })

  it('reads each one, the port 22 when none is given', () => {
    expect(readSshAddresses([address(' vpn '), { label: 'lan', host: '2001:DB8::1', port: 65_535 }])).toStrictEqual([
      { label: 'vpn', host: 'web1', port: 22 },
      { label: 'lan', host: '2001:db8::1', port: 65_535 }
    ])
    expect(readSshAddresses([{ ...address('a'), port: null }])[0]?.port).toBe(22)
    expect(readSshAddresses([{ ...address('a'), port: 1 }])[0]?.port).toBe(1)
  })

  it('takes eight and no more', () => {
    const list = (length: number) => Array.from({ length }, (_value, index) => address(String(index)))

    expect(readSshAddresses(list(SSH_ADDRESSES_MAX))).toHaveLength(8)
    expect(() => readSshAddresses(list(9))).toThrow('Invalid input')
    expect(readSshAddresses([])).toStrictEqual([])
  })

  it.each([
    ['a blank label', { label: ' ', host: 'h' }],
    ['a label over 100 characters', { label: 'a'.repeat(SSH_ADDRESS_LABEL_MAX + 1), host: 'h' }],
    ['port 0', { label: 'a', host: 'h', port: 0 }],
    ['port 65536', { label: 'a', host: 'h', port: 65_536 }],
    ['a URL for a host', { label: 'a', host: 'ssh://h' }]
  ])('refuses %s', (_label, input) => {
    expect(() => readSshAddresses([input])).toThrow('Invalid input')
  })

  it('takes a label of 100 characters', () => {
    expect(readSshAddresses([address('a'.repeat(100))])[0]?.label).toHaveLength(100)
  })
})

describe('readIdentityIds', () => {
  const ids = (length: number) => Array.from({ length }, (_value, index) => uuid(index))

  it('keeps each once, in lower case', () => {
    expect(readIdentityIds([uuid(1).toUpperCase(), uuid(2), uuid(1)])).toStrictEqual([uuid(1), uuid(2)])
  })

  it('takes sixteen and no more, a repeated one not counted', () => {
    expect(readIdentityIds([...ids(SSH_IDENTITIES_PER_USER_MAX), uuid(0)])).toHaveLength(16)
    expect(() => readIdentityIds(ids(17))).toThrow('Invalid input')
  })

  it('refuses a text that is no id', () => {
    expect(() => readIdentityIds(['one'])).toThrow('Invalid input')
  })
})
