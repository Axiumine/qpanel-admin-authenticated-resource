import { describe, expect, it } from 'vitest'

import { AUDIT_ACTIONS } from '../../src/modules/audit/actions.mts'
import { ENTITY_ID_MAX, ENTITY_TYPE_MAX, readAuditFilter } from '../../src/modules/audit/input.mts'
import { type AuditEventView, toAuditEvent } from '../../src/modules/audit/model.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown

describe('AUDIT_ACTIONS', () => {
  it('is every action the services write, by name and sorted', () => {
    expect(AUDIT_ACTIONS).toStrictEqual([
      'admin_password_reset',
      'admin_setup',
      'email_change_refused',
      'email_change_requested',
      'email_changed',
      'login_failed',
      'login_succeeded',
      'master_key_rewrapped',
      'password_change_refused',
      'password_changed',
      'password_confirm_refused',
      'refresh_reuse_detected',
      'secret_created',
      'secret_removed',
      'secret_replaced',
      'secret_revealed',
      'ssh_knock_sent'
    ])
    expect([...AUDIT_ACTIONS].sort()).toStrictEqual([...AUDIT_ACTIONS])
    expect(new Set(AUDIT_ACTIONS).size).toBe(AUDIT_ACTIONS.length)
  })
})

describe('readAuditFilter', () => {
  it('keeps nothing for no filter, for null and for an empty one', () => {
    const none = { actions: undefined, entityType: undefined, entityId: undefined, from: undefined, before: undefined }

    expect(readAuditFilter(undefined)).toStrictEqual(none)
    expect(readAuditFilter(null)).toStrictEqual(none)
    expect(readAuditFilter({})).toStrictEqual(none)
    expect(readAuditFilter({ actions: null, entityType: null, entityId: null, from: null, to: null })).toStrictEqual(none)
  })

  it('reads every field at once', () => {
    expect(
      readAuditFilter({
        actions: ['login_failed', 'secret_revealed'],
        entityType: ' secret ',
        entityId: ' 0190aaaa-bbbb ',
        from: '2026-11-01',
        to: '2026-11-28'
      })
    ).toStrictEqual({
      actions: ['login_failed', 'secret_revealed'],
      entityType: 'secret',
      entityId: '0190aaaa-bbbb',
      from: new Date('2026-11-01T00:00:00.000Z'),
      before: new Date('2026-11-29T00:00:00.000Z')
    })
  })

  describe('actions', () => {
    it.each(AUDIT_ACTIONS.map((action) => [action]))('takes %s', (action) => {
      expect(readAuditFilter({ actions: [action] }).actions).toStrictEqual([action])
    })

    it('keeps the order named and drops a repeated action', () => {
      expect(readAuditFilter({ actions: ['secret_revealed', 'admin_setup', 'secret_revealed'] }).actions).toStrictEqual([
        'secret_revealed',
        'admin_setup'
      ])
    })

    it('is no filter when none is named', () => {
      expect(readAuditFilter({ actions: [] }).actions).toBeUndefined()
    })

    it.each([
      ['an unknown action', ['nope']],
      ['one unknown among known', ['login_failed', 'nope']],
      ['a known action in another case', ['LOGIN_FAILED']],
      ['a known action with a space around it', [' login_failed ']],
      ['an empty text', ['']],
      ['a prefix of an action', ['login']]
    ])('refuses %s', (_label, actions) => {
      expect(() => readAuditFilter({ actions })).toThrow(BAD_USER_INPUT)
    })
  })

  describe('entityType and entityId', () => {
    it('trims them, and a blank one is no filter', () => {
      expect(readAuditFilter({ entityType: '  ', entityId: '\t' })).toMatchObject({
        entityType: undefined,
        entityId: undefined
      })
      expect(readAuditFilter({ entityType: ' admin ' }).entityType).toBe('admin')
      expect(readAuditFilter({ entityId: ' 1 ' }).entityId).toBe('1')
    })

    it('takes the longest value, and refuses one more character', () => {
      expect(readAuditFilter({ entityType: 't'.repeat(ENTITY_TYPE_MAX) }).entityType).toHaveLength(64)
      expect(readAuditFilter({ entityId: 'i'.repeat(ENTITY_ID_MAX) }).entityId).toHaveLength(128)
      expect(() => readAuditFilter({ entityType: 't'.repeat(ENTITY_TYPE_MAX + 1) })).toThrow(BAD_USER_INPUT)
      expect(() => readAuditFilter({ entityId: 'i'.repeat(ENTITY_ID_MAX + 1) })).toThrow(BAD_USER_INPUT)
    })

    it('has its own cap each: 128 is too long for an entity type, 64 is fine for an id', () => {
      expect(() => readAuditFilter({ entityType: 't'.repeat(65) })).toThrow(BAD_USER_INPUT)
      expect(readAuditFilter({ entityId: 'i'.repeat(65) }).entityId).toHaveLength(65)
    })

    it('refuses a NUL, which PostgreSQL would refuse as a parameter', () => {
      expect(() => readAuditFilter({ entityType: 'a\u0000b' })).toThrow(BAD_USER_INPUT)
      expect(() => readAuditFilter({ entityId: 'a\u0000b' })).toThrow(BAD_USER_INPUT)
    })
  })

  describe('from and to', () => {
    it('start the first day at midnight UTC and end the last day at the midnight after it', () => {
      expect(readAuditFilter({ from: '2026-11-28' })).toMatchObject({
        from: new Date('2026-11-28T00:00:00.000Z'),
        before: undefined
      })
      expect(readAuditFilter({ to: '2026-11-28' })).toMatchObject({
        from: undefined,
        before: new Date('2026-11-29T00:00:00.000Z')
      })
    })

    it('trim the date, and a blank one is no filter', () => {
      expect(readAuditFilter({ from: ' 2026-11-28 ' }).from).toStrictEqual(new Date('2026-11-28T00:00:00.000Z'))
      expect(readAuditFilter({ from: '  ', to: '' })).toMatchObject({ from: undefined, before: undefined })
    })

    it('take the same day on both ends: that day', () => {
      expect(readAuditFilter({ from: '2026-11-28', to: '2026-11-28' })).toMatchObject({
        from: new Date('2026-11-28T00:00:00.000Z'),
        before: new Date('2026-11-29T00:00:00.000Z')
      })
    })

    it('refuse a start after the end, by a day, a month and a year', () => {
      expect(() => readAuditFilter({ from: '2026-11-29', to: '2026-11-28' })).toThrow(BAD_USER_INPUT)
      expect(() => readAuditFilter({ from: '2026-12-01', to: '2026-11-30' })).toThrow(BAD_USER_INPUT)
      expect(() => readAuditFilter({ from: '2027-01-01', to: '2026-12-31' })).toThrow(BAD_USER_INPUT)
    })

    it('take a start before the end by a day, a month and a year', () => {
      expect(readAuditFilter({ from: '2026-11-27', to: '2026-11-28' }).before).toStrictEqual(
        new Date('2026-11-29T00:00:00.000Z')
      )
      expect(readAuditFilter({ from: '2026-10-31', to: '2026-11-01' }).before).toStrictEqual(
        new Date('2026-11-02T00:00:00.000Z')
      )
      expect(readAuditFilter({ from: '2025-12-31', to: '2026-01-01' }).before).toStrictEqual(
        new Date('2026-01-02T00:00:00.000Z')
      )
    })

    it('take the last day there is', () => {
      expect(readAuditFilter({ to: '9999-12-31' }).before).toStrictEqual(new Date('+010000-01-01T00:00:00.000Z'))
    })

    it.each([
      ['a day that does not exist', '2026-02-30'],
      ['a month that does not exist', '2026-13-01'],
      ['a date with a time', '2026-11-28T10:00:00Z'],
      ['one digit for the month', '2026-1-05'],
      ['a slash', '2026/11/28'],
      ['text around the date', 'x2026-11-28'],
      ['text after the date', '2026-11-28x'],
      ['a word', 'yesterday'],
      ['a year before 1000', '0999-01-01'],
      ['eleven characters', '2026-11-281']
    ])('refuse %s, as the start and as the end', (_label, date) => {
      expect(() => readAuditFilter({ from: date })).toThrow(BAD_USER_INPUT)
      expect(() => readAuditFilter({ to: date })).toThrow(BAD_USER_INPUT)
    })

    it('refuse a bad date even when the other end is fine', () => {
      expect(() => readAuditFilter({ from: '2026-02-30', to: '2026-12-01' })).toThrow(BAD_USER_INPUT)
      expect(() => readAuditFilter({ from: '2026-01-01', to: '2026-02-30' })).toThrow(BAD_USER_INPUT)
    })
  })
})

describe('toAuditEvent', () => {
  const row = {
    id: '42',
    occurredAt: new Date('2026-11-28T10:00:00.123Z'),
    action: 'login_failed',
    entityType: 'admin',
    entityId: '1',
    ip: '203.0.113.7',
    userAgent: 'curl/8',
    detail: { reason: 'wrong_password' }
  }

  it('answers every column, the time as ISO text in UTC and the detail as stored', () => {
    const event: AuditEventView = toAuditEvent(row)

    expect(event).toStrictEqual({
      id: '42',
      occurredAt: '2026-11-28T10:00:00.123Z',
      action: 'login_failed',
      entityType: 'admin',
      entityId: '1',
      ip: '203.0.113.7',
      userAgent: 'curl/8',
      detail: { reason: 'wrong_password' }
    })
  })

  it('answers null for what the row does not have, and an empty detail', () => {
    expect(toAuditEvent({ ...row, entityType: null, entityId: null, ip: null, userAgent: null, detail: {} })).toStrictEqual({
      id: '42',
      occurredAt: '2026-11-28T10:00:00.123Z',
      action: 'login_failed',
      entityType: null,
      entityId: null,
      ip: null,
      userAgent: null,
      detail: {}
    })
  })
})
