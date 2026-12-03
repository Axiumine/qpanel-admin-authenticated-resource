import { expect } from 'vitest'

import { AppError } from '../../src/errors/appError.mts'
import { ERROR_DEFINITIONS, type ErrorCode } from '../../src/errors/codes.mts'

export type Outcome<T> = { readonly refused: false; readonly value: T } | { readonly refused: true }

/**
 * What `read` makes of an input a property made up: its value, or a refusal. A refusal must be the `AppError` of `code` with that
 * code's fixed message and no other property, so nothing of the input can ride in it. Anything else thrown fails the property.
 */
export function outcomeOf<T>(read: () => T, code: ErrorCode): Outcome<T> {
  try {
    return { refused: false, value: read() }
  } catch (error) {
    expect(error).toBeInstanceOf(AppError)

    const refusal = error as AppError

    expect(refusal.message).toBe(ERROR_DEFINITIONS[code].message)
    expect({ ...refusal }).toStrictEqual({ code, name: 'AppError' })
    expect(refusal.cause).toBeUndefined()

    return { refused: true }
  }
}
