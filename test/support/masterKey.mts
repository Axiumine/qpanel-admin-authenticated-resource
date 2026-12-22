import { randomBytes } from 'node:crypto'
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { serializeMasterKeyRing } from '@axiumine/qpanel-common/encryption/masterKeyRing'

/** A directory of throwaway master key files. Every key in it is made up by `randomBytes`; the real key is never read. */
export interface KeyDir {
  readonly dir: string
  /** A valid ring file, mode 0600. */
  valid(): string
  /** A valid ring of two versions, the second current. Mode 0600. */
  rotated(): string
  /** A file that is not a ring, holding `marker`, which a message must never repeat. Mode 0600. */
  invalid(marker: string): string
  /** A valid ring file readable by group and others. */
  looseMode(): string
  /** A symlink to a valid file. */
  link(): string
  missing(): string
  remove(): void
}

export function createKeyDir(): KeyDir {
  const dir = mkdtempSync(join(tmpdir(), 'qpanel-resource-key-'))
  const ring = serializeMasterKeyRing({ current: 1, keys: new Map([[1, randomBytes(32)]]) })

  function write(name: string, content: string, mode: number): string {
    const path = join(dir, name)

    writeFileSync(path, content)
    chmodSync(path, mode)

    return path
  }

  return {
    dir,
    valid: () => write('valid.json', ring, 0o600),
    rotated() {
      const keys = new Map([
        [1, randomBytes(32)],
        [2, randomBytes(32)]
      ])

      return write('rotated.json', serializeMasterKeyRing({ current: 2, keys }), 0o600)
    },
    invalid: (marker) => write('invalid.json', `{ "current": 1, "keys": ${marker} `, 0o600),
    looseMode: () => write('loose.json', ring, 0o644),
    link() {
      const target = write('target.json', ring, 0o600)
      const link = join(dir, 'link.json')

      symlinkSync(target, link)

      return link
    },
    missing: () => join(dir, 'absent.json'),
    remove: () => rmSync(dir, { recursive: true, force: true })
  }
}
