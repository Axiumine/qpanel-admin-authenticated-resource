import { describe, expect, it } from 'vitest'

import type { GraphQLModule } from '../../src/graphql/module.mts'
import { MODULES } from '../../src/graphql/modules.mts'
import { buildSchema } from '../../src/graphql/schema.mts'
import { accountModule } from '../../src/modules/account/index.mts'
import { CLIENT_FIELD_NAMES } from '../../src/modules/client/fields.mts'
import { clientModule } from '../../src/modules/client/index.mts'
import { registrarModule } from '../../src/modules/registrar/index.mts'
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
      'requestEmailChange',
      'createRegistrar',
      'updateRegistrar',
      'deleteRegistrar',
      'createClient',
      'updateClient',
      'archiveClient',
      'unarchiveClient',
      'deleteClient',
      'addClientNote',
      'updateClientNote',
      'deleteClientNote'
    ])
  })

  it('does not validate when no module adds a mutation: an object type with no fields is an error', async () => {
    const probe: GraphQLModule = { name: 'probe', typeDefs: 'extend type Query { who: String }', resolvers: {} }
    const result = await graphql({ schema: buildSchema([probe]), source: '{ who }' })

    expect(result.errors?.map((error) => error.message)).toEqual(['Type Mutation must define one or more fields.'])
  })

  it('registers the session, account, registrar and client modules', () => {
    expect(MODULES).toEqual([sessionModule, accountModule, registrarModule, clientModule])
    expect(sessionModule.name).toBe('session')
    expect(accountModule.name).toBe('account')
    expect(registrarModule.name).toBe('registrar')
    expect(clientModule.name).toBe('client')
    expect(Object.keys(buildSchema(MODULES).getQueryType()?.getFields() ?? {})).toEqual([
      'session',
      'me',
      'registrars',
      'registrar',
      'clients',
      'client'
    ])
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

describe('the registrar and client schema', () => {
  const schema = buildSchema(MODULES)
  const fieldsOf = (name: string) => Object.keys((schema.getType(name) as { getFields(): Record<string, unknown> }).getFields())
  const typesOf = (name: string) =>
    Object.fromEntries(
      Object.entries(
        (schema.getType(name) as { getFields(): Record<string, { type: { toString(): string } }> }).getFields()
      ).map(([field, definition]) => [field, definition.type.toString()])
    )
  const argsOf = (operation: string) =>
    Object.fromEntries(
      (schema.getQueryType()?.getFields()[operation]?.args ?? []).map((argument) => [
        argument.name,
        { type: argument.type.toString(), default: argument.defaultValue as unknown }
      ])
    )

  it('has an optional text field in the client output and in both inputs for every field the readers know', () => {
    expect(fieldsOf('Client')).toEqual([
      'id',
      'legalName',
      ...CLIENT_FIELD_NAMES,
      'archivedAt',
      'notes',
      'createdAt',
      'updatedAt'
    ])
    expect(fieldsOf('ClientInput')).toEqual(['legalName', ...CLIENT_FIELD_NAMES])
    expect(fieldsOf('ClientUpdateInput')).toEqual(['legalName', ...CLIENT_FIELD_NAMES])

    for (const name of CLIENT_FIELD_NAMES) {
      expect(typesOf('Client')[name], name).toBe('String')
      expect(typesOf('ClientInput')[name], name).toBe('String')
      expect(typesOf('ClientUpdateInput')[name], name).toBe('String')
    }

    expect(typesOf('Client')['legalName']).toBe('String!')
    expect(typesOf('ClientInput')['legalName']).toBe('String!')
    expect(typesOf('ClientUpdateInput')['legalName']).toBe('String')
  })

  it('requires a registrar name on create only, and takes the icon as JSON', () => {
    expect(typesOf('RegistrarInput')).toEqual({ name: 'String!', websiteUrl: 'String', icon: 'IconInput' })
    expect(typesOf('RegistrarUpdateInput')).toEqual({ name: 'String', websiteUrl: 'String', icon: 'IconInput' })
    expect(typesOf('IconInput')).toEqual({ mime: 'String!', base64: 'String!' })
    expect(typesOf('Registrar')).toEqual({
      id: 'ID!',
      name: 'String!',
      websiteUrl: 'String',
      iconDataUrl: 'String',
      createdAt: 'String!',
      updatedAt: 'String!'
    })
  })

  it('gives every list the same arguments, with the defaults of the brief', () => {
    expect(argsOf('registrars')).toEqual({
      search: { type: 'String', default: undefined },
      sort: { type: 'RegistrarSort', default: undefined },
      limit: { type: 'Int', default: 25 },
      offset: { type: 'Int', default: 0 }
    })
    expect(argsOf('clients')).toEqual({
      search: { type: 'String', default: undefined },
      sort: { type: 'ClientSort', default: undefined },
      limit: { type: 'Int', default: 25 },
      offset: { type: 'Int', default: 0 },
      includeArchived: { type: 'Boolean', default: false }
    })
    expect(typesOf('RegistrarSort')).toEqual({ field: 'RegistrarSortField!', direction: 'SortDirection!' })
    expect(typesOf('ClientSort')).toEqual({ field: 'ClientSortField!', direction: 'SortDirection!' })
    expect(typesOf('RegistrarPage')).toEqual({ items: '[Registrar!]!', total: 'Int!' })
    expect(typesOf('ClientPage')).toEqual({ items: '[Client!]!', total: 'Int!' })
  })

  it('names the sortable fields, and the one SortDirection every list shares', () => {
    const values = (name: string) =>
      (schema.getType(name) as unknown as { getValues(): { name: string }[] }).getValues().map((value) => value.name)

    expect(values('SortDirection')).toEqual(['ASC', 'DESC'])
    expect(values('RegistrarSortField')).toEqual(['NAME', 'CREATED_AT', 'UPDATED_AT'])
    expect(values('ClientSortField')).toEqual(['LEGAL_NAME', 'TRADING_NAME', 'CITY', 'CREATED_AT', 'UPDATED_AT'])
  })
})
