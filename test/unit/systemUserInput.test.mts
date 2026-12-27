import { describe, expect, it } from 'vitest'

import { AppError } from '../../src/errors/appError.mts'
import { readSystemUserCreate, readSystemUserUpdate } from '../../src/modules/systemUser/input.mts'

const ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'
const FAKE = 'an-obviously-made-up-password'

/** The code of the `AppError` `read` throws. */
function codeOf(read: () => unknown): string {
  try {
    read()
  } catch (error) {
    expect(error).toBeInstanceOf(AppError)

    return (error as AppError).code
  }

  throw new Error('nothing was refused')
}

const create = (input: Record<string, unknown> = {}) => readSystemUserCreate({ idServer: ID, username: 'ada', ...input })

describe('readSystemUserCreate', () => {
  it('reads the least a user is', () => {
    expect(create()).toStrictEqual({ values: { username: 'ada' }, password: undefined })
  })

  it('reads the name, shell and note trimmed, and the password as typed', () => {
    expect(create({ username: ' www-data ', shell: ' /bin/bash ', notes: ' web ', password: ` ${FAKE} ` })).toStrictEqual({
      values: { username: 'www-data', shell: '/bin/bash', notes: 'web' },
      password: ` ${FAKE} `
    })
  })
})

describe('readSystemUserUpdate', () => {
  it('writes nothing for an empty patch', () => {
    expect(readSystemUserUpdate({})).toStrictEqual({ values: {}, password: undefined })
  })

  it('removes the shell, the note and the password with null, and the shell and the note with a blank', () => {
    expect(readSystemUserUpdate({ shell: null, notes: null, password: null })).toStrictEqual({
      values: { shell: null, notes: null },
      password: null
    })
    expect(readSystemUserUpdate({ shell: ' ', notes: '' }).values).toStrictEqual({ shell: null, notes: null })
  })

  it('takes a shell of 255 characters', () => {
    expect(readSystemUserUpdate({ shell: 'a'.repeat(255) }).values.shell).toHaveLength(255)
  })

  it.each([
    ['a blank name', { username: '  ' }],
    ['a name with a space', { username: 'a b' }],
    ['a null name', { username: null }],
    ['a shell that is too long', { shell: 'a'.repeat(256) }],
    ['a shell of two lines', { shell: '/bin/sh\n/bin/bash' }],
    ['a shell with a control character', { shell: '/bin/\u0001sh' }],
    ['an empty password', { password: '' }]
  ])('refuses %s', (_label, input) => {
    expect(codeOf(() => readSystemUserUpdate(input))).toBe('BAD_USER_INPUT')
  })
})
