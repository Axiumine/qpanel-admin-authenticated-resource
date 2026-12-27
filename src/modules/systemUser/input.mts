import { isSshUsername } from '@axiumine/qpanel-common/catalogues/ssh'

import { AppError } from '../../errors/appError.mts'
import { ifGiven, orInvalid, readNotes, readOptionalText } from '../../input/text.mts'
import { readPassword } from '../secret/plaintext.mts'

/** A shell is a path or a name on one line: at most 255 characters, no control character. */
export const SYSTEM_SHELL_MAX = 255
const SHELL = /^\P{Cc}*$/u

export interface SystemUserFieldsInput {
  readonly username?: string | null
  readonly shell?: string | null
  readonly password?: string | null
  readonly notes?: string | null
}

export type SystemUserCreateInput = SystemUserFieldsInput & { readonly idServer: string; readonly username: string }

export interface SystemUserValues {
  username?: string
  shell?: string | null
  notes?: string | null
}

/**
 * What a write does: the columns the input names, and the password: `undefined` leaves it alone, `null` removes it, a string is the
 * new plaintext. ⚠️ A plaintext: it goes to `src/modules/secret/` and nowhere else.
 */
export interface SystemUserWrite {
  readonly values: SystemUserValues
  readonly password: string | null | undefined
}

/** The user name, trimmed: the rule of an SSH user's, which every account name of a server passes. */
function readUsername(raw: string | null): string {
  const username = orInvalid(raw).trim()

  if (!isSshUsername(username)) throw new AppError('BAD_USER_INPUT')

  return username
}

/** A blank shell is `null`, as a `null` is. */
function readShell(raw: string | null): string | null {
  const text = raw === null ? null : readOptionalText(raw, SYSTEM_SHELL_MAX)

  return text === null ? null : orInvalid(SHELL.test(text) ? text : null)
}

export function readSystemUserUpdate(input: SystemUserFieldsInput): SystemUserWrite {
  const values: SystemUserValues = {}

  if (input.username !== undefined) values.username = readUsername(input.username)
  if (input.shell !== undefined) values.shell = readShell(input.shell)
  if (input.notes !== undefined) values.notes = readNotes(input.notes)

  return { values, password: input.password === null ? null : ifGiven(input.password, readPassword) }
}

export function readSystemUserCreate(
  input: SystemUserCreateInput
): SystemUserWrite & { readonly values: { readonly username: string } } {
  const { values, password } = readSystemUserUpdate(input)

  return { values: { ...values, username: readUsername(input.username) }, password }
}
