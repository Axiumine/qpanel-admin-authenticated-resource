import { describe, expect, it } from 'vitest'

import { BCRYPT_ROUNDS, createPasswordHasher } from '../../src/modules/account/passwords.mts'

describe('the password hasher', () => {
  it('hashes with bcrypt at 14 rounds by default, the cost the policy sets', async () => {
    const hasher = createPasswordHasher()
    const passwordHash = await hasher.hash('a password')

    expect(BCRYPT_ROUNDS).toBe(14)
    expect(passwordHash).toMatch(/^\$2[aby]\$14\$[./A-Za-z0-9]{53}$/)
  })

  it('hashes with the cost it is given', async () => {
    expect(await createPasswordHasher(4).hash('a password')).toMatch(/^\$2[aby]\$04\$/)
  })

  it('salts every hash, and verifies the password it hashed and no other', async () => {
    const hasher = createPasswordHasher(4)
    const first = await hasher.hash('a password')
    const second = await hasher.hash('a password')

    expect(first).not.toBe(second)
    expect(await hasher.verify('a password', first)).toBe(true)
    expect(await hasher.verify('a password', second)).toBe(true)
    expect(await hasher.verify('another password', first)).toBe(false)
    expect(await hasher.verify('', first)).toBe(false)
  })

  it('verifies against a hash made at another cost: the cost is in the hash', async () => {
    const stored = await createPasswordHasher(4).hash('a password')

    expect(await createPasswordHasher(6).verify('a password', stored)).toBe(true)
  })

  it('verifies a hash that bcrypt 1.x made at 14 rounds: the passwords already stored stay valid', async () => {
    // Made with @node-rs/bcrypt 1.10.9 before the upgrade to 2. Never regenerate it: that would test 2 against itself.
    const stored = '$2b$14$D3Ux8LxVLMhwD3dK1.nCx.CLogU7PJm5S/6QsOyg89Yjc0.mVfixa'
    const hasher = createPasswordHasher()

    expect(await hasher.verify('xx-fixture-password-from-bcrypt-1', stored)).toBe(true)
    expect(await hasher.verify('xx-fixture-password-from-bcrypt-2', stored)).toBe(false)
  })
})
