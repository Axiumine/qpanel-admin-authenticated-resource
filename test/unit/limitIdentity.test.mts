import { describe, expect, it } from 'vitest'

import { limitIdentity } from '../../src/auth/limitIdentity.mts'

describe('limitIdentity', () => {
  it('is the login the session descends from, not the admin: there is one admin and many logins', () => {
    expect(limitIdentity({ adminId: '1', claims: { email: 'admin@example.test', familyId: 'made-up-family' } })).toBe(
      'made-up-family'
    )
  })

  it('is the admin for an access hash that carries no family (written before there was one)', () => {
    expect(limitIdentity({ adminId: '1', claims: { email: 'admin@example.test' } })).toBe('1')
    expect(limitIdentity({ adminId: '1', claims: {} })).toBe('1')
  })

  it('tells two logins of the admin apart, and does not mix them with the admin', () => {
    const own = limitIdentity({ adminId: '1', claims: { familyId: 'made-up-family-one' } })
    const other = limitIdentity({ adminId: '1', claims: { familyId: 'made-up-family-two' } })

    expect(new Set([own, other, limitIdentity({ adminId: '1', claims: {} })]).size).toBe(3)
  })
})
