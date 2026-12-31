import { describe, expect, it } from 'vitest'

import { type DbNodeRow, toDbInstanceNode } from '../../src/modules/dbInstance/model.mts'
import { toIsoImage } from '../../src/modules/isoImage/model.mts'

/** What a row becomes where the database's own rules never let the service meet it: the views themselves, with no server. */
describe('toDbInstanceNode', () => {
  it('gives a node with no written address the defaults, and says that none was written', () => {
    const row: DbNodeRow = {
      id: 'node-1',
      idDbInstance: 'ins-1',
      idDatacenter: 'dc-1',
      datacenterName: 'FSN1',
      idServer: null,
      server: undefined,
      addresses: [],
      nodeRole: null,
      position: 0,
      createdAt: new Date('2026-12-23T10:00:00.000Z'),
      updatedAt: new Date('2026-12-23T10:00:00.000Z')
    }

    expect(toDbInstanceNode('postgres', row).addresses).toStrictEqual([
      { host: '', port: 5432, customHost: null, customPort: null }
    ])
    expect(toDbInstanceNode('neo4j', row).port).toBe(7687)
    expect(toDbInstanceNode('qdrant', row).port).toBe(6333)
  })
})

describe('toIsoImage', () => {
  const at = new Date('2026-12-23T10:00:00.000Z')
  const row = (imageMime: string | null, imageBytes: Buffer | null) => ({
    id: 'iso-1',
    name: 'Debian',
    imageMime,
    imageBytes,
    createdAt: at,
    updatedAt: at
  })

  it('gives a picture as a data URL', () => {
    expect(toIsoImage(row('image/png', Buffer.from('a'))).imageDataUrl).toBe('data:image/png;base64,YQ==')
  })

  it.each([
    ['no picture', null, null],
    ['a type with no bytes', 'image/png', null],
    ['bytes with no type', null, Buffer.from('a')]
  ])('gives no data URL for %s', (_case, mime, bytes) => {
    expect(toIsoImage(row(mime, bytes)).imageDataUrl).toBeNull()
  })
})
