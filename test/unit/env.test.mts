import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ENV_FILE_NAMES, findUp, loadEnvFile, loadEnvFiles } from '../../src/env.mts'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'qpanel-resource-env-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('findUp', () => {
  it('finds a file in the starting directory', () => {
    writeFileSync(join(root, 'marker.test-file'), '')

    expect(findUp('marker.test-file', root)).toBe(join(root, 'marker.test-file'))
  })

  it('walks up to the nearest directory that has the file', () => {
    const deep = join(root, 'a', 'b')
    mkdirSync(deep, { recursive: true })
    writeFileSync(join(root, 'marker.test-file'), '')
    writeFileSync(join(root, 'a', 'marker.test-file'), '')

    expect(findUp('marker.test-file', deep)).toBe(join(root, 'a', 'marker.test-file'))
  })

  it('answers undefined when no directory up to the root has it', () => {
    expect(findUp('qpanel-resource-no-such-file.test-file', root)).toBeUndefined()
  })
})

describe('loadEnvFile', () => {
  it('sets the variables of the file and returns their names', () => {
    const file = join(root, 'one.env')
    writeFileSync(file, 'ALPHA=1\nBETA="two words"\n')
    const env: NodeJS.ProcessEnv = {}

    expect(loadEnvFile(file, env).sort()).toEqual(['ALPHA', 'BETA'])
    expect(env).toEqual({ ALPHA: '1', BETA: 'two words' })
  })

  it('never overrides a value that is already set', () => {
    const file = join(root, 'one.env')
    writeFileSync(file, 'ALPHA=from-file\n')
    const env: NodeJS.ProcessEnv = { ALPHA: 'exported' }

    expect(loadEnvFile(file, env)).toEqual([])
    expect(env['ALPHA']).toBe('exported')
  })

  it('lets a value in the file fill a variable that is exported empty', () => {
    const file = join(root, 'one.env')
    writeFileSync(file, 'ALPHA=from-file\n')
    const env: NodeJS.ProcessEnv = { ALPHA: '' }

    expect(loadEnvFile(file, env)).toEqual(['ALPHA'])
    expect(env['ALPHA']).toBe('from-file')
  })

  it('ignores an empty value in the file', () => {
    const file = join(root, 'one.env')
    writeFileSync(file, 'ALPHA=\n')
    const env: NodeJS.ProcessEnv = {}

    expect(loadEnvFile(file, env)).toEqual([])
    expect(env).toEqual({})
  })

  it('treats a missing file as nothing to load', () => {
    expect(loadEnvFile(join(root, 'absent.env'), {})).toEqual([])
  })

  it('rethrows any other read error', () => {
    expect(() => loadEnvFile(root, {})).toThrow(/EISDIR/)
  })

  it('defaults to the process environment', () => {
    const file = join(root, 'one.env')
    writeFileSync(file, 'QPANEL_RESOURCE_ENV_TEST_ONLY=1\n')

    try {
      expect(loadEnvFile(file)).toEqual(['QPANEL_RESOURCE_ENV_TEST_ONLY'])
      expect(process.env['QPANEL_RESOURCE_ENV_TEST_ONLY']).toBe('1')
    } finally {
      delete process.env['QPANEL_RESOURCE_ENV_TEST_ONLY']
    }
  })
})

describe('loadEnvFiles', () => {
  it('loads the shared file first, then the repo file, from the nearest ones above the working directory', () => {
    const repo = join(root, 'repo')
    mkdirSync(repo)
    writeFileSync(join(root, '.env.shared'), 'SHARED_ONLY=s\nBOTH=from-shared\n')
    writeFileSync(join(repo, '.env'), 'REPO_ONLY=r\nBOTH=from-repo\n')
    const env: NodeJS.ProcessEnv = {}

    expect(loadEnvFiles(repo, env).sort()).toEqual(['BOTH', 'REPO_ONLY', 'SHARED_ONLY'])
    expect(env).toEqual({ SHARED_ONLY: 's', BOTH: 'from-shared', REPO_ONLY: 'r' })
  })

  it('loads nothing when neither file exists above the working directory', () => {
    expect(loadEnvFiles(root, {})).toEqual([])
  })

  it('names the two files in the order they are loaded', () => {
    expect(ENV_FILE_NAMES).toEqual(['.env.shared', '.env'])
  })

  it('defaults to the working directory and the process environment', () => {
    // The real workspace may or may not have the files: the call must simply not throw and not print a value.
    expect(Array.isArray(loadEnvFiles())).toBe(true)
  })
})
