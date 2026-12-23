import { describe, expect, it } from 'vitest'

import {
  DATACENTER_NAME_MAX,
  DATACENTER_PROVIDER_MAX,
  DATACENTER_REGION_MAX,
  GEO_REGION_NAME_MAX,
  GEO_SEARCH_MAX,
  MAP_ZOOM_MAX,
  readDatacenterCreate,
  readDatacenterName,
  readDatacenterUpdate,
  readMapView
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
    expect(readDatacenterCreate({ name: ' A ', region: 'r' })).toStrictEqual({ name: 'A', region: 'r' })
    expect(readDatacenterCreate({ name: 'A', provider: ' Hetzner ', region: ' fsn1 ', notes: ' n ' })).toStrictEqual({
      name: 'A',
      provider: 'Hetzner',
      region: 'fsn1',
      notes: 'n'
    })
  })

  it('clears a text with null or a blank text', () => {
    expect(readDatacenterCreate({ name: 'A', provider: null, region: 'r', notes: '' })).toStrictEqual({
      name: 'A',
      provider: null,
      region: 'r',
      notes: null
    })
  })

  it('takes a GEO Region alone or beside the region, its name trimmed', () => {
    const geoRegion = { name: ' Falkenstein ', latitude: 50.4779, longitude: 12.3713 }
    const columns = { geoRegion: 'Falkenstein', latitude: 50.4779, longitude: 12.3713 }

    expect(readDatacenterCreate({ name: 'A', geoRegion })).toStrictEqual({ name: 'A', ...columns })
    expect(readDatacenterCreate({ name: 'A', region: 'fsn1', geoRegion })).toStrictEqual({
      name: 'A',
      region: 'fsn1',
      ...columns
    })
    expect(readDatacenterCreate({ name: 'A', region: 'fsn1', geoRegion: null })).toStrictEqual({
      name: 'A',
      region: 'fsn1',
      geoRegion: null,
      latitude: null,
      longitude: null
    })
  })

  it.each([
    ['neither is named', {}],
    ['both are null', { region: null, geoRegion: null }],
    ['the region is blank', { region: '  ' }]
  ])('refuses a datacenter with no region of either kind: %s', (_label, fields) => {
    expect(() => readDatacenterCreate({ name: 'A', ...fields })).toThrow(BAD_USER_INPUT)
  })

  it('refuses a blank name', () => {
    expect(() => readDatacenterCreate({ name: ' ', region: 'r' })).toThrow(BAD_USER_INPUT)
  })

  it('caps the provider and the region at 100 characters and the notes at 10000', () => {
    expect(DATACENTER_PROVIDER_MAX).toBe(100)
    expect(DATACENTER_REGION_MAX).toBe(100)
    expect(readDatacenterCreate({ name: 'A', region: 'r', provider: 'p'.repeat(100) }).provider).toHaveLength(100)
    expect(readDatacenterCreate({ name: 'A', region: 'r'.repeat(100) }).region).toHaveLength(100)
    expect(readDatacenterCreate({ name: 'A', region: 'r', notes: 'n'.repeat(10_000) }).notes).toHaveLength(10_000)
    expect(() => readDatacenterCreate({ name: 'A', region: 'r', provider: 'p'.repeat(101) })).toThrow(BAD_USER_INPUT)
    expect(() => readDatacenterCreate({ name: 'A', region: 'r'.repeat(101) })).toThrow(BAD_USER_INPUT)
    expect(() => readDatacenterCreate({ name: 'A', region: 'r', notes: 'n'.repeat(10_001) })).toThrow(BAD_USER_INPUT)
  })

  it('refuses a NUL, which PostgreSQL refuses in text', () => {
    expect(() => readDatacenterCreate({ name: 'A', region: 'r', provider: 'a\u0000b' })).toThrow(BAD_USER_INPUT)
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
        geoRegion: null,
        latitude: null,
        longitude: null,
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
      geoRegion: null,
      notes: 'o',
      createdAt: '2026-11-28T10:00:00.123Z',
      updatedAt: '2026-11-28T11:30:00.456Z'
    })
  })
})

describe('the GEO Region of an input', () => {
  const at = (latitude: number, longitude: number, name = 'x') => ({ geoRegion: { name, latitude, longitude } })

  it('takes the ends of the globe', () => {
    expect(readDatacenterUpdate(at(-90, -180))).toStrictEqual({ geoRegion: 'x', latitude: -90, longitude: -180 })
    expect(readDatacenterUpdate(at(90, 180))).toStrictEqual({ geoRegion: 'x', latitude: 90, longitude: 180 })
    expect(readDatacenterUpdate(at(0, 0, 'n'.repeat(GEO_REGION_NAME_MAX))).geoRegion).toHaveLength(300)
    expect(GEO_SEARCH_MAX).toBe(200)
  })

  it.each([
    ['a latitude over 90', at(90.001, 0)],
    ['a latitude under -90', at(-90.001, 0)],
    ['a longitude over 180', at(0, 180.001)],
    ['a longitude under -180', at(0, -180.001)],
    ['a blank name', at(0, 0, '  ')],
    ['a name over 300 characters', at(0, 0, 'n'.repeat(301))]
  ])('refuses %s', (_label, input) => {
    expect(() => readDatacenterUpdate(input)).toThrow(BAD_USER_INPUT)
  })

  it('clears all three columns with null', () => {
    expect(readDatacenterUpdate({ geoRegion: null })).toStrictEqual({ geoRegion: null, latitude: null, longitude: null })
  })
})

describe('readMapView', () => {
  it('takes a point on the globe at a zoom level of the tiles, and nothing beside', () => {
    expect(MAP_ZOOM_MAX).toBe(19)
    expect(readMapView({ latitude: -90, longitude: -180, zoom: 0 })).toStrictEqual({ latitude: -90, longitude: -180, zoom: 0 })
    expect(readMapView({ latitude: 90, longitude: 180, zoom: 19 })).toStrictEqual({ latitude: 90, longitude: 180, zoom: 19 })
  })

  it.each([
    { latitude: 90.001, longitude: 0, zoom: 1 },
    { latitude: 0, longitude: -180.001, zoom: 1 },
    { latitude: 0, longitude: 0, zoom: -1 },
    { latitude: 0, longitude: 0, zoom: 20 }
  ])('refuses %j', (view) => {
    expect(() => readMapView(view)).toThrow(BAD_USER_INPUT)
  })
})
