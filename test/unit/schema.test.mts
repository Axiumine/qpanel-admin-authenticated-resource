import { describe, expect, it } from 'vitest'

import type { GraphQLModule } from '../../src/graphql/module.mts'
import { MODULES } from '../../src/graphql/modules.mts'
import { buildSchema } from '../../src/graphql/schema.mts'
import { accountModule } from '../../src/modules/account/index.mts'
import { sessionModule } from '../../src/modules/session/index.mts'
import { graphql } from '../support/graphql.mts'

describe('buildSchema', () => {
  it('merges the Query extensions of several modules into one Query type', () => {
    const one: GraphQLModule = {
      name: 'one',
      typeDefs: 'extend type Query { one: String }',
      resolvers: { Query: { one: () => '1' } }
    }
    const two: GraphQLModule = {
      name: 'two',
      typeDefs: 'extend type Query { two: String }',
      resolvers: { Query: { two: () => '2' } }
    }
    const schema = buildSchema([one, two])

    expect(Object.keys(schema.getQueryType()?.getFields() ?? {}).sort()).toEqual(['one', 'two'])
  })

  it('has the Mutation root the account module extends', () => {
    expect(Object.keys(buildSchema(MODULES).getMutationType()?.getFields() ?? {})).toEqual([
      'changePassword',
      'requestEmailChange'
    ])
  })

  it('does not validate when no module adds a mutation: an object type with no fields is an error', async () => {
    const probe: GraphQLModule = { name: 'probe', typeDefs: 'extend type Query { who: String }', resolvers: {} }
    const result = await graphql({ schema: buildSchema([probe]), source: '{ who }' })

    expect(result.errors?.map((error) => error.message)).toEqual(['Type Mutation must define one or more fields.'])
  })

  it('registers the session and the account modules', () => {
    expect(MODULES).toEqual([sessionModule, accountModule])
    expect(sessionModule.name).toBe('session')
    expect(accountModule.name).toBe('account')
    expect(Object.keys(buildSchema(MODULES).getQueryType()?.getFields() ?? {})).toEqual(['session', 'me'])
  })

  it('hands each resolver the context it is executed with', async () => {
    const probe: GraphQLModule = {
      name: 'probe',
      typeDefs: 'extend type Query { who: String }',
      resolvers: { Query: { who: (_parent: unknown, _args: unknown, context: { name: string }) => context.name } }
    }

    const result = await graphql({
      schema: buildSchema([accountModule, probe]),
      source: '{ who }',
      contextValue: { name: 'ada' }
    })

    expect(result).toEqual({ data: { who: 'ada' } })
  })
})
