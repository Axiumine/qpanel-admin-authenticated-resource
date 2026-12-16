import type { RequestContext } from '../../context.mts'
import { changePassword } from './changePassword.mts'
import { readEmailClaim } from './claims.mts'
import { confirmPassword } from './confirmPassword.mts'
import { requestEmailChange } from './requestEmailChange.mts'

/** `Query.me`: the admin's email, from the session's claims. */
export function readMe(_parent: unknown, _args: unknown, context: RequestContext): { email: string } {
  return { email: readEmailClaim(context.session) }
}

export const resolvers = {
  Query: { me: readMe },
  Mutation: { changePassword, confirmPassword, requestEmailChange }
}
