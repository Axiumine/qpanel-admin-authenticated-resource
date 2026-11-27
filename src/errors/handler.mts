import type Koa from 'koa'

import { classifyError } from './classify.mts'
import { ERROR_DEFINITIONS, toErrorBody } from './codes.mts'
import type { ErrorReporter } from './report.mts'

/**
 * The outermost Koa middleware: whatever a later middleware throws (authentication, the method check, the body parser,
 * the context function) becomes the status of its code and a GraphQL-shaped body, `{ errors: [{ message, extensions: { code } }] }`,
 * which is what urql reads on any status. The cause of an `INTERNAL_SERVER_ERROR` goes to `report` and nowhere else.
 *
 * It swallows the error: nothing is rethrown and Koa's default `error` listener (which prints the stack) never runs.
 */
export function createErrorHandler(report: ErrorReporter): Koa.Middleware {
  return async (ctx, next) => {
    try {
      await next()
    } catch (error) {
      const code = classifyError(error)

      if (code === 'INTERNAL_SERVER_ERROR') report(error)

      ctx.status = ERROR_DEFINITIONS[code].status
      ctx.body = toErrorBody(code)
    }
  }
}
