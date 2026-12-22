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

/** One field of a key: four bytes of length, then the bytes. */
function field(bytes: Buffer | string): Buffer {
  const length = Buffer.alloc(4)

  length.writeUInt32BE(Buffer.byteLength(bytes))

  return Buffer.concat([length, Buffer.from(bytes)])
}

const base64 = (...parts: Buffer[]) => Buffer.concat(parts).toString('base64')

/** A key as `ssh` writes one: the name of its type, then one field of `rest` bytes. */
const blob = (type: string, rest = 3) => base64(field(type), field(Buffer.alloc(rest, 7)))

const uuid = (index: number) => `0190aaaa-bbbb-7ccc-8ddd-${String(index).padStart(12, 'a')}`

describe('readHostKey', () => {
  const line = (type: string, parts: Buffer[]) => `${type} ${base64(field(type), ...parts.map(field))}`
  const part = Buffer.alloc(32, 7)

  // The fields of each type after its name: as many as the type has, one fewer is a paste cut off, one more is not that key.
  it.each([
    ['ssh-ed25519', 1],
    ['ssh-rsa', 2],
    ['ssh-dss', 4],
    ['ecdsa-sha2-nistp256', 2],
    ['ecdsa-sha2-nistp384', 2],
    ['ecdsa-sha2-nistp521', 2],
    ['sk-ssh-ed25519@openssh.com', 2],
    ['sk-ecdsa-sha2-nistp256@openssh.com', 3]
  ])('keeps a %s key of %i fields, and no other number of them', (type, count) => {
    const parts = (length: number) => Array.from({ length }, () => part)

    expect(readHostKey(line(type, parts(count)))).toBe(line(type, parts(count)))
    expect(() => readHostKey(line(type, parts(count - 1)))).toThrow('Invalid input')
    expect(() => readHostKey(line(type, parts(count + 1)))).toThrow('Invalid input')
  })

  it('keeps a key of a type it does not know with any number of fields after the name, an empty one among them', () => {
    const type = 'made-up@example.test'

    expect(readHostKey(line(type, [Buffer.alloc(0)]))).toBe(line(type, [Buffer.alloc(0)]))
    expect(readHostKey(line(type, [part, part, part]))).toBe(line(type, [part, part, part]))
    expect(() => readHostKey(line(type, []))).toThrow('Invalid input')
  })

  it('refuses a certificate by the end of its type, so a type that only holds that mark is a key', () => {
    const type = 'made-up-cert-v01@openssh.com.example.test'

    expect(readHostKey(line(type, [part]))).toBe(line(type, [part]))
  })

  it('drops the comment and the space around the line', () => {
    expect(readHostKey(`\n ssh-ed25519 ${blob('ssh-ed25519')} root@web1 2026 \n`)).toBe(`ssh-ed25519 ${blob('ssh-ed25519')}`)
  })

  it.each([
    ['nothing', ''],
    ['a type alone', 'ssh-rsa'],
    ['a host before the key, as ssh-keyscan prints it', `web1 ssh-ed25519 ${blob('ssh-ed25519')}`],
    ['two lines', `ssh-ed25519 ${blob('ssh-ed25519')}\nssh-ed25519 ${blob('ssh-ed25519')}`],
    ['another type than the key holds', `ssh-ed25519 ${blob('ssh-rsa')}`],
    ['base64 without its padding', `ssh-ed25519 ${blob('ssh-ed25519', 3).replace(/=+$/u, '')}`],
    ['a key too short to name a type', 'ssh-rsa AAAA'],
    ['a private key', '-----BEGIN MADE UP-----'],
    ['the name of the type and no key', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5'],
    ['a key cut off inside a field', `ssh-ed25519 ${base64(field('ssh-ed25519'), field(part).subarray(0, 20))}`],
    ['bytes after the last field', `ssh-ed25519 ${base64(field('ssh-ed25519'), field(part), Buffer.alloc(3))}`],
    ['a certificate', `ssh-ed25519-cert-v01@openssh.com ${blob('ssh-ed25519-cert-v01@openssh.com')}`]
  ])('refuses %s', (_label, given) => {
    expect(() => readHostKey(given)).toThrow('Invalid input')
  })

  it('takes a key of at most 2048 characters, the comment not counted', () => {
    const type = 'ssh-ed25519'
    // 'ssh-ed25519 ' is 12 characters and the base64 grows in fours, so 12 + 2036 is the longest that fits.
    const longest = `${type} ${blob(type, (2036 / 4) * 3 - 8 - type.length)}`

    expect(longest).toHaveLength(SSH_HOST_KEY_MAX)
    expect(readHostKey(`${longest} ${'c'.repeat(200)}`)).toBe(longest)
    expect(() => readHostKey(`${type} ${blob(type, (2036 / 4) * 3 - 7 - type.length)}`)).toThrow('Invalid input')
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
