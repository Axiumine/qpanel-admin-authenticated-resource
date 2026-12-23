import { describe, expect, it } from 'vitest'

import {
  DATACENTER_NAME_MAX,
  DATACENTER_PROVIDER_MAX,
  DATACENTER_REGION_MAX,
  readDatacenterCreate,
  readDatacenterName,
  readDatacenterUpdate
} from '../../src/modules/datacenter/input.mts'
import { toDatacenter } from '../../src/modules/datacenter/model.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown

describe('readDatacenterName', () => {
  it('trims, and takes 1 to 100 characters', () => {
    expect(DATACENTER_NAME_MAX).toBe(100)
    expect(readDatacenterName('  Hetzner FSN1  ')).toBe('Hetzner FSN1')
    expect(readDatacenterName('x'.repeat(100))).toHaveLength(100)
    expect(() => readDatacenterName('x'.repeat(101))).toThrow(BAD_USER_INPUT)
  })

  it.each([[''], ['   '], [null], ['a\u0000b']])('refuses %j: a datacenter has a name', (raw) => {
    expect(() => readDatacenterName(raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readDatacenterCreate', () => {
  it('writes only the columns the input names, trimmed, with the name always there', () => {
    expect(readDatacenterCreate({ name: ' A ' })).toStrictEqual({ name: 'A' })
    expect(readDatacenterCreate({ name: 'A', provider: ' Hetzner ', region: ' fsn1 ', notes: ' n ' })).toStrictEqual({
      name: 'A',
      provider: 'Hetzner',
      region: 'fsn1',
      notes: 'n'
    })
  })

  it('clears a text with null or a blank text', () => {
    expect(readDatacenterCreate({ name: 'A', provider: null, region: '  ', notes: '' })).toStrictEqual({
      name: 'A',
      provider: null,
      region: null,
      notes: null
    })
  })

  it('refuses a blank name', () => {
    expect(() => readDatacenterCreate({ name: ' ' })).toThrow(BAD_USER_INPUT)
  })

  it('caps the provider and the region at 100 characters and the notes at 10000', () => {
    expect(DATACENTER_PROVIDER_MAX).toBe(100)
    expect(DATACENTER_REGION_MAX).toBe(100)
    expect(readDatacenterCreate({ name: 'A', provider: 'p'.repeat(100) }).provider).toHaveLength(100)
    expect(readDatacenterCreate({ name: 'A', region: 'r'.repeat(100) }).region).toHaveLength(100)
    expect(readDatacenterCreate({ name: 'A', notes: 'n'.repeat(10_000) }).notes).toHaveLength(10_000)
    expect(() => readDatacenterCreate({ name: 'A', provider: 'p'.repeat(101) })).toThrow(BAD_USER_INPUT)
    expect(() => readDatacenterCreate({ name: 'A', region: 'r'.repeat(101) })).toThrow(BAD_USER_INPUT)
    expect(() => readDatacenterCreate({ name: 'A', notes: 'n'.repeat(10_001) })).toThrow(BAD_USER_INPUT)
  })

  it('refuses a NUL, which PostgreSQL refuses in text', () => {
    expect(() => readDatacenterCreate({ name: 'A', provider: 'a\u0000b' })).toThrow(BAD_USER_INPUT)
    expect(() => readDatacenterCreate({ name: 'A', region: 'a\u0000b' })).toThrow(BAD_USER_INPUT)
  })
})

describe('readDatacenterUpdate', () => {
  it('writes only the columns the input names', () => {
    expect(readDatacenterUpdate({})).toStrictEqual({})
    expect(readDatacenterUpdate({ name: ' B ' })).toStrictEqual({ name: 'B' })
    expect(readDatacenterUpdate({ provider: 'p' })).toStrictEqual({ provider: 'p' })
    expect(readDatacenterUpdate({ region: 'r' })).toStrictEqual({ region: 'r' })
    expect(readDatacenterUpdate({ notes: 'n' })).toStrictEqual({ notes: 'n' })
  })

  it('clears the provider, the region and the notes with null or a blank text, and never the name', () => {
    expect(readDatacenterUpdate({ provider: null, region: null, notes: null })).toStrictEqual({
      provider: null,
      region: null,
      notes: null
    })
    expect(readDatacenterUpdate({ provider: ' ', region: ' ', notes: ' ' })).toStrictEqual({
      provider: null,
      region: null,
      notes: null
    })
    expect(() => readDatacenterUpdate({ name: null })).toThrow(BAD_USER_INPUT)
    expect(() => readDatacenterUpdate({ name: '  ' })).toThrow(BAD_USER_INPUT)
  })
})

describe('toDatacenter', () => {
  it('answers the columns and the timestamps as ISO text', () => {
    expect(
      toDatacenter({
        id: 'i',
        name: 'n',
        provider: 'p',
        region: 'r',
        notes: 'o',
        geoRegion: null,
        latitude: null,
        longitude: null,
        createdAt: new Date('2026-11-28T10:00:00.123Z'),
        updatedAt: new Date('2026-11-28T11:30:00.456Z')
      })
    ).toStrictEqual({
      id: 'i',
      name: 'n',
      provider: 'p',
      region: 'r',
      notes: 'o',
      createdAt: '2026-11-28T10:00:00.123Z',
      updatedAt: '2026-11-28T11:30:00.456Z'
    })
  })
})
