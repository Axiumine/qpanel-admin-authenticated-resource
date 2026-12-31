import type { GraphQLArgument } from 'graphql'
import { describe, expect, it } from 'vitest'

import type { GraphQLModule } from '../../src/graphql/module.mts'
import { MODULES } from '../../src/graphql/modules.mts'
import { buildSchema } from '../../src/graphql/schema.mts'
import { accountModule } from '../../src/modules/account/index.mts'
import { appDatabaseModule } from '../../src/modules/appDatabase/index.mts'
import { auditModule } from '../../src/modules/audit/index.mts'
import { CLIENT_FIELD_NAMES } from '../../src/modules/client/fields.mts'
import { clientModule } from '../../src/modules/client/index.mts'
import { datacenterModule } from '../../src/modules/datacenter/index.mts'
import { datacenterProviderModule } from '../../src/modules/datacenterProvider/index.mts'
import { dbAccountModule } from '../../src/modules/dbAccount/index.mts'
import { dbInstanceModule } from '../../src/modules/dbInstance/index.mts'
import { domainModule } from '../../src/modules/domain/index.mts'
import { gpuModule } from '../../src/modules/gpu/index.mts'
import { isoImageModule } from '../../src/modules/isoImage/index.mts'
import { pageNoteModule } from '../../src/modules/pageNote/index.mts'
import { registrarModule } from '../../src/modules/registrar/index.mts'
import { secretModule } from '../../src/modules/secret/index.mts'
import { serverModule } from '../../src/modules/server/index.mts'
import { serviceModule } from '../../src/modules/service/index.mts'
import { serviceCredentialModule } from '../../src/modules/serviceCredential/index.mts'
import { sessionModule } from '../../src/modules/session/index.mts'
import { sshModule } from '../../src/modules/ssh/index.mts'
import { statsModule } from '../../src/modules/stats/index.mts'
import { subdomainModule } from '../../src/modules/subdomain/index.mts'
import { systemUserModule } from '../../src/modules/systemUser/index.mts'
import { graphql, GraphQLObjectType, valueFromAST } from '../support/graphql.mts'

/** The default an argument of the SDL declares, as the value a resolver gets: graphql 17 keeps the literal. */
const defaultOf = ({ default: declared, type }: GraphQLArgument): unknown =>
  declared?.literal === undefined ? undefined : valueFromAST(declared.literal, type)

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
      'confirmPassword',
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
      'deleteClientNote',
      'createDomain',
      'updateDomain',
      'createLanDomain',
      'updateLanDomain',
      'deleteDomain',
      'createSubdomain',
      'updateSubdomain',
      'deleteSubdomain',
      'createService',
      'updateService',
      'deleteService',
      'createDatacenterProvider',
      'updateDatacenterProvider',
      'deleteDatacenterProvider',
      'createDatacenter',
      'updateDatacenter',
      'deleteDatacenter',
      'saveDatacenterMapView',
      'saveDatacenterDetailMapView',
      'createServer',
      'updateServer',
      'deleteServer',
      'createIsoImage',
      'updateIsoImage',
      'deleteIsoImage',
      'createGpu',
      'updateGpu',
      'deleteGpu',
      'setSshEndpoint',
      'deleteSshEndpoint',
      'knockServer',
      'setSshAddresses',
      'addSshHostKey',
      'deleteSshHostKey',
      'createSshIdentity',
      'updateSshIdentity',
      'deleteSshIdentity',
      'setSshUserIdentities',
      'createSshUser',
      'updateSshUser',
      'deleteSshUser',
      'createSshKey',
      'updateSshKey',
      'deleteSshKey',
      'createSystemUser',
      'updateSystemUser',
      'deleteSystemUser',
      'createDbInstance',
      'updateDbInstance',
      'deleteDbInstance',
      'createDbAccount',
      'updateDbAccount',
      'deleteDbAccount',
      'createAppDatabase',
      'updateAppDatabase',
      'deleteAppDatabase',
      'createAppDatabaseUser',
      'updateAppDatabaseUser',
      'deleteAppDatabaseUser',
      'linkSubdomainDatabaseUser',
      'unlinkSubdomainDatabaseUser',
      'revealSecret',
      'createServiceCredential',
      'updateServiceCredential',
      'deleteServiceCredential',
      'savePageNote'
    ])
  })

  it('does not validate when no module adds a mutation: an object type with no fields is an error', async () => {
    const probe: GraphQLModule = { name: 'probe', typeDefs: 'extend type Query { who: String }', resolvers: {} }
    const result = await graphql({ schema: buildSchema([probe]), source: '{ who }' })

    expect(result.errors?.map((error) => error.message)).toEqual(['Type Mutation must define one or more fields.'])
  })

  it('registers every module of the service, in the order their type definitions are merged', () => {
    expect(MODULES).toEqual([
      sessionModule,
      accountModule,
      registrarModule,
      clientModule,
      domainModule,
      subdomainModule,
      serviceModule,
      datacenterProviderModule,
      datacenterModule,
      serverModule,
      isoImageModule,
      gpuModule,
      sshModule,
      systemUserModule,
      dbInstanceModule,
      dbAccountModule,
      appDatabaseModule,
      secretModule,
      auditModule,
      statsModule,
      serviceCredentialModule,
      pageNoteModule
    ])
    expect(sessionModule.name).toBe('session')
    expect(accountModule.name).toBe('account')
    expect(registrarModule.name).toBe('registrar')
    expect(clientModule.name).toBe('client')
    expect(domainModule.name).toBe('domain')
    expect(subdomainModule.name).toBe('subdomain')
    expect(serviceModule.name).toBe('service')
    expect(serviceCredentialModule.name).toBe('serviceCredential')
    expect(datacenterModule.name).toBe('datacenter')
    expect(datacenterProviderModule.name).toBe('datacenterProvider')
    expect(serverModule.name).toBe('server')
    expect(isoImageModule.name).toBe('isoImage')
    expect(gpuModule.name).toBe('gpu')
    expect(sshModule.name).toBe('ssh')
    expect(systemUserModule.name).toBe('systemUser')
    expect(dbInstanceModule.name).toBe('dbInstance')
    expect(dbAccountModule.name).toBe('dbAccount')
    expect(appDatabaseModule.name).toBe('appDatabase')
    expect(secretModule.name).toBe('secret')
    expect(auditModule.name).toBe('audit')
    expect(statsModule.name).toBe('stats')
    expect(pageNoteModule.name).toBe('pageNote')
    expect(Object.keys(buildSchema(MODULES).getQueryType()?.getFields() ?? {})).toEqual([
      'session',
      'me',
      'registrars',
      'registrar',
      'clients',
      'client',
      'domains',
      'domain',
      'datacenterProviders',
      'datacenterProvider',
      'datacenters',
      'datacenter',
      'datacenterMap',
      'geoRegionSearch',
      'servers',
      'server',
      'isoImages',
      'isoImage',
      'gpus',
      'sshJumpUsers',
      'sshIdentities',
      'sshIdentity',
      'dbInstances',
      'dbInstance',
      'dbAccount',
      'appDatabaseUser',
      'auditEvents',
      'auditActions',
      'globalStats',
      'clientStats',
      'engineStats',
      'pageNote'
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
        { type: argument.type.toString(), default: defaultOf(argument) }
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
      'updatedAt',
      'domains'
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
      filter: { type: 'RegistrarFilter', default: undefined },
      sort: { type: '[RegistrarSort!]', default: undefined },
      limit: { type: 'Int', default: 25 },
      offset: { type: 'Int', default: 0 }
    })
    expect(argsOf('clients')).toEqual({
      search: { type: 'String', default: undefined },
      filter: { type: 'ClientFilter', default: undefined },
      sort: { type: '[ClientSort!]', default: undefined },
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
    expect(values('RegistrarSortField')).toEqual(['NAME', 'WEBSITE_URL', 'CREATED_AT', 'UPDATED_AT'])
    expect(values('ClientSortField')).toEqual([
      'LEGAL_NAME',
      'TRADING_NAME',
      'CITY',
      'EMAIL',
      'STATUS',
      'CREATED_AT',
      'UPDATED_AT'
    ])
  })
})

describe('the domain schema', () => {
  const schema = buildSchema(MODULES)
  const typesOf = (name: string) =>
    Object.fromEntries(
      Object.entries(
        (schema.getType(name) as { getFields(): Record<string, { type: { toString(): string } }> }).getFields()
      ).map(([field, definition]) => [field, definition.type.toString()])
    )
  const values = (name: string) =>
    (schema.getType(name) as unknown as { getValues(): { name: string; value: unknown }[] }).getValues()

  it('answers the names, the dates, the days left and the billing columns of a domain', () => {
    expect(typesOf('Domain')).toEqual({
      id: 'ID!',
      kind: 'DomainKind!',
      name: 'String!',
      unicodeName: 'String!',
      idRegistrar: 'ID',
      registrarName: 'String',
      idClient: 'ID',
      clientName: 'String',
      expiresOn: 'String',
      daysToExpiry: 'Int',
      priceCents: 'Int',
      invoiceFrequency: 'InvoiceFrequency',
      paymentTermsDays: 'Int',
      autoRenew: 'Boolean!',
      notes: 'String',
      createdAt: 'String!',
      updatedAt: 'String!',
      subdomains: '[Subdomain!]!'
    })
    expect(typesOf('DomainPage')).toEqual({ items: '[Domain!]!', total: 'Int!' })
    expect(typesOf('DomainSort')).toEqual({ field: 'DomainSortField!', direction: 'SortDirection!' })
  })

  it('requires on create the five columns with no default, and nothing on update', () => {
    expect(typesOf('DomainInput')).toEqual({
      name: 'String!',
      idRegistrar: 'ID!',
      idClient: 'ID!',
      expiresOn: 'String!',
      priceCents: 'Int!',
      invoiceFrequency: 'InvoiceFrequency',
      paymentTermsDays: 'Int',
      autoRenew: 'Boolean',
      notes: 'String'
    })
    expect(typesOf('DomainUpdateInput')).toEqual({
      name: 'String',
      idRegistrar: 'ID',
      idClient: 'ID',
      expiresOn: 'String',
      priceCents: 'Int',
      invoiceFrequency: 'InvoiceFrequency',
      paymentTermsDays: 'Int',
      autoRenew: 'Boolean',
      notes: 'String'
    })
  })

  it('asks of a LAN website a name alone, with a client and notes if it has them', () => {
    expect(typesOf('LanDomainInput')).toEqual({ name: 'String!', idClient: 'ID', notes: 'String' })
    expect(typesOf('LanDomainUpdateInput')).toEqual({ name: 'String', idClient: 'ID', notes: 'String' })
    expect(values('DomainKind').map((value) => [value.name, value.value])).toEqual([
      ['PUBLIC', 'public'],
      ['LAN', 'lan']
    ])
  })

  it('gives the list the arguments of every list, the three filters and the kind, public unless said', () => {
    const args = Object.fromEntries(
      (schema.getQueryType()?.getFields()['domains']?.args ?? []).map((argument) => [
        argument.name,
        { type: argument.type.toString(), default: defaultOf(argument) }
      ])
    )

    expect(args).toEqual({
      search: { type: 'String', default: undefined },
      filter: { type: 'DomainFilter', default: undefined },
      sort: { type: '[DomainSort!]', default: undefined },
      limit: { type: 'Int', default: 25 },
      offset: { type: 'Int', default: 0 },
      idClient: { type: 'ID', default: undefined },
      idRegistrar: { type: 'ID', default: undefined },
      expiringWithinDays: { type: 'Int', default: undefined },
      kind: { type: 'DomainKind!', default: 'public' }
    })
    expect(values('DomainSortField').map((value) => value.name)).toEqual([
      'NAME',
      'REGISTRAR_NAME',
      'CLIENT_NAME',
      'EXPIRES_ON',
      'PRICE_CENTS',
      'CREATED_AT',
      'UPDATED_AT'
    ])
  })

  it('adds the domains a client holds to Client', () => {
    expect(typesOf('Client')['domains']).toBe('[Domain!]!')
  })

  it('shows the database enums in upper case and stores them as the database spells them', () => {
    expect(values('Environment').map((value) => [value.name, value.value])).toEqual([
      ['DEVELOPMENT', 'development'],
      ['TESTING', 'testing'],
      ['STAGING', 'staging'],
      ['PRODUCTION', 'production']
    ])
    expect(values('InvoiceFrequency').map((value) => [value.name, value.value])).toEqual([
      ['MONTHLY', 'monthly'],
      ['QUARTERLY', 'quarterly'],
      ['SEMIANNUAL', 'semiannual'],
      ['ANNUAL', 'annual'],
      ['ONE_OFF', 'one_off']
    ])
    expect(values('DbEngine').map((value) => [value.name, value.value])).toEqual([
      ['MONGODB', 'mongodb'],
      ['REDIS', 'redis'],
      ['POSTGRES', 'postgres'],
      ['MYSQL', 'mysql'],
      ['NEO4J', 'neo4j'],
      ['QDRANT', 'qdrant']
    ])
    expect(values('DbTopology').map((value) => [value.name, value.value])).toEqual([
      ['STANDALONE', 'standalone'],
      ['REPLICA_SET', 'replica_set'],
      ['SHARDED', 'sharded'],
      ['CLUSTER', 'cluster'],
      ['SENTINEL', 'sentinel']
    ])
    expect(values('RaidKind').map((value) => [value.name, value.value])).toEqual([
      ['HARDWARE', 'hardware'],
      ['SOFTWARE', 'software']
    ])
    expect(values('RaidLevel').map((value) => [value.name, value.value])).toEqual([
      ['RAID0', 'raid0'],
      ['RAID1', 'raid1'],
      ['RAID5', 'raid5'],
      ['RAID6', 'raid6'],
      ['RAID10', 'raid10'],
      ['RAID50', 'raid50'],
      ['RAID60', 'raid60']
    ])
  })
})

describe('the subdomain and service schema', () => {
  const schema = buildSchema(MODULES)
  const typesOf = (name: string) =>
    Object.fromEntries(
      Object.entries(
        (schema.getType(name) as { getFields(): Record<string, { type: { toString(): string } }> }).getFields()
      ).map(([field, definition]) => [field, definition.type.toString()])
    )

  it('answers the label, both forms of the FQDN, the environment and the services of a subdomain', () => {
    expect(typesOf('Subdomain')).toEqual({
      id: 'ID!',
      idDomain: 'ID!',
      label: 'String!',
      fqdn: 'String!',
      unicodeFqdn: 'String!',
      environment: 'Environment',
      notes: 'String',
      createdAt: 'String!',
      updatedAt: 'String!',
      services: '[Service!]!',
      databaseUsers: '[AppDatabaseUser!]!'
    })
    expect(typesOf('Domain')['subdomains']).toBe('[Subdomain!]!')
  })

  it('requires the parent and the label on create, and neither on update, where a subdomain does not move', () => {
    expect(typesOf('SubdomainInput')).toEqual({
      idDomain: 'ID!',
      label: 'String!',
      environment: 'Environment',
      notes: 'String',
      services: '[SubdomainServiceInput!]',
      idAppDatabaseUsers: '[ID!]',
      newDatabaseUsers: '[SubdomainNewDatabaseUserInput!]'
    })
    expect(typesOf('SubdomainUpdateInput')).toEqual({ label: 'String', environment: 'Environment', notes: 'String' })
  })

  it('answers the port and the billing group of a service, all nullable but the name', () => {
    expect(typesOf('Service')).toEqual({
      id: 'ID!',
      idSubdomain: 'ID!',
      name: 'String!',
      port: 'Int',
      idServer: 'ID',
      server: 'Server',
      host: 'String',
      url: 'String',
      version: 'String',
      repositoryUrl: 'String',
      priceCents: 'Int',
      invoiceFrequency: 'InvoiceFrequency',
      paymentTermsDays: 'Int',
      notes: 'String',
      createdAt: 'String!',
      updatedAt: 'String!',
      credentials: '[ServiceCredential!]!'
    })
  })

  it('requires the parent and the name on create, and neither on update, where a service does not move', () => {
    expect(typesOf('ServiceInput')).toEqual({
      idSubdomain: 'ID!',
      name: 'String!',
      port: 'Int',
      idServer: 'ID',
      host: 'String',
      url: 'String',
      version: 'String',
      repositoryUrl: 'String',
      priceCents: 'Int',
      invoiceFrequency: 'InvoiceFrequency',
      paymentTermsDays: 'Int',
      notes: 'String'
    })
    expect(typesOf('ServiceUpdateInput')).toEqual({
      name: 'String',
      port: 'Int',
      idServer: 'ID',
      host: 'String',
      url: 'String',
      version: 'String',
      repositoryUrl: 'String',
      priceCents: 'Int',
      invoiceFrequency: 'InvoiceFrequency',
      paymentTermsDays: 'Int',
      notes: 'String'
    })
  })
})

describe('the inputs of a subdomain made with its contents', () => {
  const schema = buildSchema(MODULES)
  const typesOf = (name: string) =>
    Object.fromEntries(
      Object.entries(
        (schema.getType(name) as { getFields(): Record<string, { type: { toString(): string } }> }).getFields()
      ).map(([field, definition]) => [field, definition.type.toString()])
    )

  it('takes a service as ServiceInput does but without the subdomain', () => {
    const { idSubdomain, ...service } = typesOf('ServiceInput')

    expect(idSubdomain).toBe('ID!')
    expect(typesOf('SubdomainServiceInput')).toEqual(service)
  })

  it('takes a new user as AppDatabaseUserInput does, with a database that exists or a new one in place of its id', () => {
    const { idAppDatabase, ...user } = typesOf('AppDatabaseUserInput')

    expect(idAppDatabase).toBe('ID!')
    expect(typesOf('SubdomainNewDatabaseUserInput')).toEqual({
      ...user,
      idAppDatabase: 'ID',
      newDatabase: 'SubdomainNewDatabaseInput'
    })
    expect(typesOf('SubdomainNewDatabaseInput')).toEqual(typesOf('AppDatabaseInput'))
  })
})

describe('the server schema', () => {
  const schema = buildSchema(MODULES)
  const typesOf = (name: string) =>
    Object.fromEntries(
      Object.entries(
        (schema.getType(name) as { getFields(): Record<string, { type: { toString(): string } }> }).getFields()
      ).map(([field, definition]) => [field, definition.type.toString()])
    )

  it('answers the datacenter, the name, the notes, the address lists and the hardware, and moves no server in an update', () => {
    expect(typesOf('Server')).toEqual({
      id: 'ID!',
      idDatacenter: 'ID!',
      datacenterName: 'String!',
      name: 'String!',
      notes: 'String',
      publicIpv4: '[String!]!',
      publicIpv6: '[String!]!',
      publicReverseDns: '[ServerReverseDns!]!',
      privateIpv4: '[String!]!',
      privateIpv6: '[String!]!',
      floatingIps: '[String!]!',
      model: 'String',
      cpuKind: 'CpuKind',
      cpuModel: 'String',
      cpuCount: 'Int',
      cpuCores: 'Int',
      cpuThreads: 'Int',
      ramGb: 'Int',
      networkCards: '[ServerNetworkCard!]!',
      disks: '[ServerDisk!]!',
      raidGroups: '[ServerRaidGroup!]!',
      gpus: '[ServerGpu!]!',
      monthlyPriceCents: 'Int',
      monthlyPriceCurrency: 'Currency!',
      renewalMonths: 'Int',
      nextRenewalOn: 'String',
      isoImage: 'IsoImage',
      createdAt: 'String!',
      updatedAt: 'String!',
      sshEndpoint: 'SshEndpoint',
      sshUsers: '[SshUser!]!',
      systemUsers: '[SystemUser!]!',
      sshAddresses: '[SshAddress!]!',
      sshHostKeys: '[SshHostKey!]!'
    })
    expect(typesOf('ServerInput')).toEqual({
      idDatacenter: 'ID!',
      name: 'String!',
      notes: 'String',
      publicIpv4: '[String!]',
      publicIpv6: '[String!]',
      publicReverseDns: '[ServerReverseDnsInput!]',
      privateIpv4: '[String!]',
      privateIpv6: '[String!]',
      floatingIps: '[String!]',
      model: 'String',
      cpuKind: 'CpuKind',
      cpuModel: 'String',
      cpuCount: 'Int',
      cpuCores: 'Int',
      cpuThreads: 'Int',
      ramGb: 'Int',
      networkCards: '[ServerNetworkCardInput!]',
      disks: '[ServerDiskInput!]',
      raidGroups: '[ServerRaidGroupInput!]',
      gpus: '[ServerGpuInput!]',
      monthlyPriceCents: 'Int',
      monthlyPriceCurrency: 'Currency',
      renewalMonths: 'Int',
      idIsoImage: 'ID',
      createdOn: 'String'
    })
    expect(typesOf('ServerUpdateInput')).toEqual({
      name: 'String',
      notes: 'String',
      publicIpv4: '[String!]',
      publicIpv6: '[String!]',
      publicReverseDns: '[ServerReverseDnsInput!]',
      privateIpv4: '[String!]',
      privateIpv6: '[String!]',
      floatingIps: '[String!]',
      model: 'String',
      cpuKind: 'CpuKind',
      cpuModel: 'String',
      cpuCount: 'Int',
      cpuCores: 'Int',
      cpuThreads: 'Int',
      ramGb: 'Int',
      networkCards: '[ServerNetworkCardInput!]',
      disks: '[ServerDiskInput!]',
      raidGroups: '[ServerRaidGroupInput!]',
      gpus: '[ServerGpuInput!]',
      monthlyPriceCents: 'Int',
      monthlyPriceCurrency: 'Currency',
      renewalMonths: 'Int',
      idIsoImage: 'ID',
      createdOn: 'String'
    })
    expect(typesOf('ServerRaidGroup')).toEqual({ kind: 'RaidKind!', level: 'RaidLevel!', disks: '[ServerDisk!]!' })
    expect(typesOf('ServerRaidGroupInput')).toEqual({ kind: 'RaidKind!', level: 'RaidLevel!', disks: '[ServerDiskInput!]!' })
    expect(typesOf('ServerPage')).toEqual({ items: '[Server!]!', total: 'Int!' })
    const disk = { sizeGb: 'Int!', technology: 'DiskTechnology!', model: 'String', nvmeGen: 'Int', sataSpeedMbps: 'Int' }
    expect(typesOf('ServerDisk')).toEqual(disk)
    expect(typesOf('ServerDiskInput')).toEqual(disk)
    const card = { ports: 'Int!', speedMbps: 'Int!', model: 'String' }
    expect(typesOf('ServerNetworkCard')).toEqual(card)
    expect(typesOf('ServerNetworkCardInput')).toEqual(card)
  })

  it('lists with the arguments every list has, the datacenter and the provider to narrow it and the sort of its own', () => {
    const servers = schema.getQueryType()?.getFields()['servers']

    expect(servers?.args.map((arg) => [arg.name, arg.type.toString(), defaultOf(arg)])).toEqual([
      ['idDatacenter', 'ID', undefined],
      ['idDatacenterProvider', 'ID', undefined],
      ['search', 'String', undefined],
      ['filter', 'ServerFilter', undefined],
      ['sort', '[ServerSort!]', undefined],
      ['limit', 'Int', 25],
      ['offset', 'Int', 0]
    ])
    expect(
      (schema.getType('ServerSortField') as unknown as { getValues(): { name: string }[] })
        .getValues()
        .map((value) => value.name)
    ).toEqual(['NAME', 'DATACENTER_NAME', 'ISO_IMAGE', 'CPU_COUNT', 'RAM_GB', 'DISK_GB', 'CREATED_AT', 'UPDATED_AT'])
  })
})

describe('the SSH schema', () => {
  const schema = buildSchema(MODULES)
  const typesOf = (name: string) =>
    Object.fromEntries(
      Object.entries(
        (schema.getType(name) as { getFields(): Record<string, { type: { toString(): string } }> }).getFields()
      ).map(([field, definition]) => [field, definition.type.toString()])
    )
  const values = (name: string) =>
    (schema.getType(name) as unknown as { getValues(): { name: string; value: unknown }[] })
      .getValues()
      .map((value) => [value.name, value.value])
  const timestamps = { createdAt: 'String!', updatedAt: 'String!' }
  const knock = {
    knockSequence: '[KnockPort!]!',
    knockCloseSequence: '[KnockPort!]!',
    knockDelayMs: 'Int'
  }

  it('answers the address of a server, its knock and the hosts passed through', () => {
    expect(typesOf('KnockPort')).toEqual({ port: 'Int!', protocol: 'KnockProtocol!' })
    expect(typesOf('SshEndpoint')).toEqual({
      idServer: 'ID!',
      host: 'String!',
      port: 'Int!',
      ...knock,
      knockOpenSeconds: 'Int',
      idJumpUser: 'ID',
      jumps: '[SshHop!]!',
      ...timestamps
    })
    expect(typesOf('SshHop')).toEqual({
      idServer: 'ID!',
      serverName: 'String!',
      idUser: 'ID!',
      username: 'String!',
      host: 'String!',
      port: 'Int!',
      keyLocations: '[String!]!',
      ...knock
    })
    expect(typesOf('SshJumpUser')).toEqual({
      idUser: 'ID!',
      username: 'String!',
      idServer: 'ID!',
      serverName: 'String!',
      datacenterName: 'String!'
    })
  })

  it('answers the other addresses, the host keys and the shared identities of the SSH side', () => {
    expect(typesOf('SshAddress')).toEqual({ id: 'ID!', label: 'String!', host: 'String!', port: 'Int!' })
    expect(typesOf('SshAddressInput')).toEqual({ label: 'String!', host: 'String!', port: 'Int' })
    expect(typesOf('SshHostKey')).toEqual({
      id: 'ID!',
      publicKey: 'String!',
      keyType: 'String!',
      fingerprint: 'String!',
      createdAt: 'String!'
    })

    const { idSshUser, ...ofKey } = typesOf('SshKey')

    expect(idSshUser).toBe('ID!')
    expect(typesOf('SshIdentity')).toEqual({ ...ofKey, userCount: 'Int!' })
    expect(typesOf('SshIdentityPage')).toEqual({ items: '[SshIdentity!]!', total: 'Int!' })
  })

  it('answers users and keys with the ids of their secrets and no secret', () => {
    expect(typesOf('SshUser')).toEqual({
      id: 'ID!',
      idServer: 'ID!',
      username: 'String!',
      logins: '[SshLogin!]!',
      keys: '[SshKey!]!',
      identities: '[SshIdentity!]!',
      ...timestamps
    })
    expect(typesOf('SshLogin')).toEqual({
      id: 'ID!',
      methods: '[SshAuthMethod!]!',
      hasPassword: 'Boolean!',
      passwordSecretId: 'ID',
      hasOtp: 'Boolean!',
      otpSecretId: 'ID',
      notes: 'String'
    })
    expect(typesOf('SshKey')).toEqual({
      id: 'ID!',
      idSshUser: 'ID!',
      kind: 'SshKeyKind!',
      label: 'String!',
      publicKey: 'String',
      certificate: 'String',
      location: 'String',
      hasPrivateKey: 'Boolean!',
      privateKeySecretId: 'ID',
      hasPassphrase: 'Boolean!',
      passphraseSecretId: 'ID',
      hasPin: 'Boolean!',
      pinSecretId: 'ID',
      ...timestamps
    })
  })

  it('takes secrets in the inputs alone, and changes neither the kind of a key nor the server of a user', () => {
    const texts = { publicKey: 'String', certificate: 'String', location: 'String' }
    const secrets = { privateKey: 'String', passphrase: 'String', pin: 'String' }

    expect(typesOf('KnockPortInput')).toEqual({ port: 'Int!', protocol: 'KnockProtocol!' })
    expect(typesOf('SshEndpointInput')).toEqual({
      host: 'String!',
      port: 'Int',
      knockSequence: '[KnockPortInput!]',
      knockCloseSequence: '[KnockPortInput!]',
      knockDelayMs: 'Int',
      knockOpenSeconds: 'Int',
      idJumpUser: 'ID'
    })
    expect(typesOf('SshKeyInput')).toEqual({ kind: 'SshKeyKind!', label: 'String!', ...texts, ...secrets })
    expect(typesOf('SshKeyUpdateInput')).toEqual({ label: 'String', ...texts, ...secrets })
    expect(typesOf('SshUserInput')).toEqual({
      idServer: 'ID!',
      username: 'String!',
      logins: '[SshLoginInput!]!',
      keys: '[SshKeyInput!]'
    })
    expect(typesOf('SshUserUpdateInput')).toEqual({
      username: 'String',
      logins: '[SshLoginUpdateInput!]'
    })
    const way = { methods: '[SshAuthMethod!]!', password: 'String', otp: 'String', notes: 'String' }

    expect(typesOf('SshLoginInput')).toEqual(way)
    expect(typesOf('SshLoginUpdateInput')).toEqual({ id: 'ID', ...way })
  })

  it('maps the methods, the kinds and the protocols to what the database stores', () => {
    expect(values('SshAuthMethod')).toEqual([
      ['PUBLICKEY', 'publickey'],
      ['PASSWORD', 'password'],
      ['KEYBOARD_INTERACTIVE', 'keyboard-interactive'],
      ['GSSAPI_WITH_MIC', 'gssapi-with-mic'],
      ['HOSTBASED', 'hostbased']
    ])
    expect(values('SshKeyKind')).toEqual([
      ['KEY', 'key'],
      ['SECURITY_KEY', 'security_key'],
      ['CERTIFICATE', 'certificate']
    ])
    expect(values('KnockProtocol')).toEqual([
      ['TCP', 'tcp'],
      ['UDP', 'udp']
    ])
  })
})

describe('the datacenter schema', () => {
  const schema = buildSchema(MODULES)
  const typesOf = (name: string) =>
    Object.fromEntries(
      Object.entries(
        (schema.getType(name) as { getFields(): Record<string, { type: { toString(): string } }> }).getFields()
      ).map(([field, definition]) => [field, definition.type.toString()])
    )

  it('answers the name, the provider, both regions and the notes, and takes them as one input', () => {
    expect(typesOf('Datacenter')).toEqual({
      id: 'ID!',
      name: 'String!',
      idDatacenterProvider: 'ID',
      providerName: 'String',
      region: 'String',
      geoRegion: 'GeoRegion',
      notes: 'String',
      mapView: 'DatacenterMapView',
      createdAt: 'String!',
      updatedAt: 'String!'
    })
    expect(typesOf('GeoRegion')).toEqual({ name: 'String!', latitude: 'Float!', longitude: 'Float!' })
    expect(typesOf('DatacenterMap')).toEqual({ view: 'DatacenterMapView', locations: '[DatacenterLocation!]!' })
    expect(typesOf('DatacenterLocation')).toEqual({
      id: 'ID!',
      name: 'String!',
      idDatacenterProvider: 'ID',
      providerName: 'String',
      providerColor: 'String',
      geoRegion: 'GeoRegion!',
      servers: '[String!]!'
    })
    expect(typesOf('DatacenterMapView')).toEqual({ latitude: 'Float!', longitude: 'Float!', zoom: 'Int!' })
    expect(typesOf('DatacenterInput')).toEqual({
      name: 'String!',
      idDatacenterProvider: 'ID',
      region: 'String',
      geoRegion: 'GeoRegionInput',
      notes: 'String'
    })
    expect(typesOf('DatacenterUpdateInput')).toEqual({
      name: 'String',
      idDatacenterProvider: 'ID',
      region: 'String',
      geoRegion: 'GeoRegionInput',
      notes: 'String'
    })
  })

  it('asks a datacenter provider for its name alone, and answers no password', () => {
    expect(typesOf('DatacenterProvider')).toEqual({
      id: 'ID!',
      name: 'String!',
      websiteUrl: 'String',
      username: 'String',
      hasPassword: 'Boolean!',
      logoDataUrl: 'String',
      color: 'String',
      secretId: 'ID',
      createdAt: 'String!',
      updatedAt: 'String!'
    })
    expect(typesOf('DatacenterProviderInput')).toEqual({
      name: 'String!',
      websiteUrl: 'String',
      username: 'String',
      password: 'String',
      logo: 'IconInput',
      color: 'String'
    })
    expect(typesOf('DatacenterProviderUpdateInput')).toEqual({
      name: 'String',
      websiteUrl: 'String',
      username: 'String',
      password: 'String',
      logo: 'IconInput',
      color: 'String'
    })
  })

  it('lists with the arguments every list has, the sort of its own and a page', () => {
    const args = Object.fromEntries(
      (schema.getQueryType()?.getFields()['datacenters']?.args ?? []).map((argument) => [
        argument.name,
        { type: argument.type.toString(), default: defaultOf(argument) }
      ])
    )

    expect(args).toEqual({
      search: { type: 'String', default: undefined },
      filter: { type: 'DatacenterFilter', default: undefined },
      sort: { type: '[DatacenterSort!]', default: undefined },
      limit: { type: 'Int', default: 25 },
      offset: { type: 'Int', default: 0 }
    })
    expect(typesOf('DatacenterSort')).toEqual({ field: 'DatacenterSortField!', direction: 'SortDirection!' })
    expect(typesOf('DatacenterPage')).toEqual({ items: '[Datacenter!]!', total: 'Int!' })
    expect(
      (schema.getType('DatacenterSortField') as unknown as { getValues(): { name: string }[] })
        .getValues()
        .map((value) => value.name)
    ).toEqual(['NAME', 'PROVIDER', 'REGION', 'GEO_REGION', 'CREATED_AT', 'UPDATED_AT'])
  })
})

describe('the database instance schema', () => {
  const schema = buildSchema(MODULES)
  const typesOf = (name: string) =>
    Object.fromEntries(
      Object.entries(
        (schema.getType(name) as { getFields(): Record<string, { type: { toString(): string } }> }).getFields()
      ).map(([field, definition]) => [field, definition.type.toString()])
    )

  it('answers the instance with its nodes, and the params as a JSON object', () => {
    expect(typesOf('DbInstance')).toEqual({
      id: 'ID!',
      engine: 'DbEngine!',
      name: 'String!',
      version: 'String',
      topology: 'DbTopology!',
      replicaSetName: 'String',
      environments: '[Environment!]!',
      tls: 'Boolean!',
      srvHost: 'String',
      params: 'JSONObject!',
      notes: 'String',
      nodes: '[DbInstanceNode!]!',
      accounts: '[DbAccount!]!',
      appDatabases: '[AppDatabase!]!',
      createdAt: 'String!',
      updatedAt: 'String!'
    })
    expect(typesOf('DbInstanceNode')).toEqual({
      id: 'ID!',
      idDatacenter: 'ID!',
      datacenterName: 'String!',
      idServer: 'ID',
      serverName: 'String',
      addresses: '[DbInstanceNodeAddress!]!',
      host: 'String!',
      port: 'Int!',
      nodeRole: 'String',
      position: 'Int!'
    })
    expect(typesOf('DbInstanceNodeAddress')).toEqual({ host: 'String!', port: 'Int!', customHost: 'String', customPort: 'Int' })
  })

  it('requires the engine, the name, the topology, the environments and the nodes on create, and none on update, which has no engine', () => {
    expect(typesOf('DbInstanceInput')).toEqual({
      engine: 'DbEngine!',
      name: 'String!',
      version: 'String',
      topology: 'DbTopology!',
      replicaSetName: 'String',
      environments: '[Environment!]!',
      tls: 'Boolean',
      srvHost: 'String',
      params: 'JSONObject',
      notes: 'String',
      nodes: '[DbInstanceNodeInput!]!'
    })
    expect(typesOf('DbInstanceUpdateInput')).toEqual({
      name: 'String',
      version: 'String',
      topology: 'DbTopology',
      replicaSetName: 'String',
      environments: '[Environment!]',
      tls: 'Boolean',
      srvHost: 'String',
      params: 'JSONObject',
      notes: 'String',
      nodes: '[DbInstanceNodeInput!]'
    })
    expect(typesOf('DbInstanceNodeInput')).toEqual({
      idServer: 'ID!',
      addresses: '[DbInstanceNodeAddressInput!]',
      nodeRole: 'String'
    })
    expect(typesOf('DbInstanceNodeAddressInput')).toEqual({ host: 'String', port: 'Int' })
  })

  it('lists with the arguments every list has and the four filters', () => {
    const args = Object.fromEntries(
      (schema.getQueryType()?.getFields()['dbInstances']?.args ?? []).map((argument) => [
        argument.name,
        { type: argument.type.toString(), default: defaultOf(argument) }
      ])
    )

    expect(args).toEqual({
      search: { type: 'String', default: undefined },
      filter: { type: 'DbInstanceFilter', default: undefined },
      sort: { type: '[DbInstanceSort!]', default: undefined },
      limit: { type: 'Int', default: 25 },
      offset: { type: 'Int', default: 0 },
      engine: { type: 'DbEngine', default: undefined },
      environment: { type: 'Environment', default: undefined },
      idDatacenter: { type: 'ID', default: undefined },
      idDatacenterProvider: { type: 'ID', default: undefined }
    })
    expect(typesOf('DbInstanceSort')).toEqual({ field: 'DbInstanceSortField!', direction: 'SortDirection!' })
    expect(typesOf('DbInstancePage')).toEqual({ items: '[DbInstance!]!', total: 'Int!' })
    expect(
      (schema.getType('DbInstanceSortField') as unknown as { getValues(): { name: string }[] })
        .getValues()
        .map((value) => value.name)
    ).toEqual(['NAME', 'ENGINE', 'TOPOLOGY', 'DATACENTERS', 'ENVIRONMENTS', 'NODE_COUNT', 'CREATED_AT', 'UPDATED_AT'])
  })

  it('passes a JSON object through as it comes, in a variable and in a literal, and answers it as it is stored', () => {
    const scalar = schema.getType('JSONObject') as unknown as {
      serialize(value: unknown): unknown
      parseValue(value: unknown): unknown
    }

    expect(scalar.parseValue({ a: 1, b: [true] })).toEqual({ a: 1, b: [true] })
    expect(scalar.serialize({ a: 'x' })).toEqual({ a: 'x' })
  })
})

describe('the management account schema', () => {
  const schema = buildSchema(MODULES)
  const typesOf = (name: string) =>
    Object.fromEntries(
      Object.entries(
        (schema.getType(name) as { getFields(): Record<string, { type: { toString(): string } }> }).getFields()
      ).map(([field, definition]) => [field, definition.type.toString()])
    )

  it('answers an account with no password, no ciphertext and no hash, only whether one is stored and the id that reveals it', () => {
    expect(typesOf('DbAccount')).toEqual({
      id: 'ID!',
      idDbInstance: 'ID!',
      username: 'String!',
      authDatabase: 'String',
      hostPattern: 'String',
      roles: '[String!]!',
      hasPassword: 'Boolean!',
      secretId: 'ID',
      knownRoles: '[String!]!',
      unknownRoles: '[String!]!',
      notes: 'String',
      instance: 'DbInstance!',
      createdAt: 'String!',
      updatedAt: 'String!'
    })
  })

  it('takes the password as a write-only input: a nullable string, on the create and on the update', () => {
    expect(typesOf('DbAccountInput')).toEqual({
      idDbInstance: 'ID!',
      username: 'String!',
      authDatabase: 'String',
      hostPattern: 'String',
      roles: '[String!]',
      password: 'String',
      notes: 'String'
    })
    expect(typesOf('DbAccountUpdateInput')).toEqual({
      username: 'String',
      authDatabase: 'String',
      hostPattern: 'String',
      roles: '[String!]',
      password: 'String',
      notes: 'String'
    })
  })

  it('has the three operations on an account and the one reveal, and the reveal is a mutation that answers a string', () => {
    const mutations = schema.getMutationType()?.getFields() ?? {}

    expect(mutations['createDbAccount']?.type.toString()).toBe('DbAccount!')
    expect(mutations['updateDbAccount']?.type.toString()).toBe('DbAccount!')
    expect(mutations['deleteDbAccount']?.type.toString()).toBe('Boolean!')
    expect(mutations['revealSecret']?.type.toString()).toBe('String!')
    expect(mutations['revealSecret']?.args.map((argument) => `${argument.name}: ${argument.type.toString()}`)).toEqual([
      'id: ID!'
    ])
  })

  it('has no output field named for a password, a secret or a ciphertext but the flags and secret ids of whoever stores one, and the two mutations', () => {
    const names = Object.values(schema.getTypeMap())
      .filter((type) => type instanceof GraphQLObjectType && !type.name.startsWith('__'))
      .flatMap((type) => Object.keys((type as InstanceType<typeof GraphQLObjectType>).getFields()))

    // `hasPassword` of a management account, of an application database user, of an SSH way to log in, of a datacenter provider
    // and of a system user; the SSH ids are those of a way to log in and of an SSH key.
    expect(names.filter((name) => /password|plaintext|cipher|secret|dek|authTag|iv$/iu.test(name)).sort()).toEqual([
      'changePassword',
      'confirmPassword',
      'hasPassword',
      'hasPassword',
      'hasPassword',
      'hasPassword',
      'hasPassword',
      'otpSecretId',
      'passphraseSecretId',
      'passphraseSecretId',
      'passwordSecretId',
      'passwordSecretId',
      'pinSecretId',
      'pinSecretId',
      'privateKeySecretId',
      'privateKeySecretId',
      'revealSecret',
      'secretId',
      'secretId',
      'secretId',
      'secretId'
    ])
  })
})

describe('the system user schema', () => {
  const schema = buildSchema(MODULES)
  const typesOf = (name: string) =>
    Object.fromEntries(
      Object.entries(
        (schema.getType(name) as { getFields(): Record<string, { type: { toString(): string } }> }).getFields()
      ).map(([field, definition]) => [field, definition.type.toString()])
    )

  it('answers a user with the id of its password, never the password, and takes the three fields as options', () => {
    expect(typesOf('SystemUser')).toEqual({
      id: 'ID!',
      idServer: 'ID!',
      username: 'String!',
      shell: 'String',
      notes: 'String',
      hasPassword: 'Boolean!',
      passwordSecretId: 'ID',
      createdAt: 'String!',
      updatedAt: 'String!'
    })
    expect(typesOf('SystemUserInput')).toEqual({
      idServer: 'ID!',
      username: 'String!',
      shell: 'String',
      password: 'String',
      notes: 'String'
    })
    expect(typesOf('SystemUserUpdateInput')).toEqual({
      username: 'String',
      shell: 'String',
      password: 'String',
      notes: 'String'
    })
  })
})

describe('the application database schema', () => {
  const schema = buildSchema(MODULES)
  const typesOf = (name: string) =>
    Object.fromEntries(
      Object.entries(
        (schema.getType(name) as { getFields(): Record<string, { type: { toString(): string } }> }).getFields()
      ).map(([field, definition]) => [field, definition.type.toString()])
    )

  it('answers a database with its users and its instance, which is where the connection data is reached from', () => {
    expect(typesOf('AppDatabase')).toEqual({
      id: 'ID!',
      idDbInstance: 'ID!',
      name: 'String!',
      users: '[AppDatabaseUser!]!',
      instance: 'DbInstance!',
      subdomains: '[Subdomain!]!',
      createdAt: 'String!',
      updatedAt: 'String!'
    })
  })

  it('answers a user with no password, no ciphertext and no hash, with the names of its database and instance, and its subdomains', () => {
    expect(typesOf('AppDatabaseUser')).toEqual({
      id: 'ID!',
      idAppDatabase: 'ID!',
      databaseName: 'String!',
      idDbInstance: 'ID!',
      instanceName: 'String!',
      engine: 'DbEngine!',
      username: 'String!',
      authDatabase: 'String',
      hostPattern: 'String',
      roles: '[String!]!',
      hasPassword: 'Boolean!',
      secretId: 'ID',
      knownRoles: '[String!]!',
      unknownRoles: '[String!]!',
      notes: 'String',
      createdAt: 'String!',
      updatedAt: 'String!',
      appDatabase: 'AppDatabase!',
      subdomains: '[Subdomain!]!'
    })
  })

  it('takes the password of a user as a write-only nullable string, and takes no engine, no instance and no secret id', () => {
    expect(typesOf('AppDatabaseUserInput')).toEqual({
      idAppDatabase: 'ID!',
      username: 'String!',
      authDatabase: 'String',
      hostPattern: 'String',
      roles: '[String!]',
      password: 'String',
      notes: 'String'
    })
    expect(typesOf('AppDatabaseUserUpdateInput')).toEqual({
      username: 'String',
      authDatabase: 'String',
      hostPattern: 'String',
      roles: '[String!]',
      password: 'String',
      notes: 'String'
    })
  })

  it('creates a database in an instance and renames it, and cannot move it', () => {
    expect(typesOf('AppDatabaseInput')).toEqual({ idDbInstance: 'ID!', name: 'String!' })
    expect(typesOf('AppDatabaseUpdateInput')).toEqual({ name: 'String' })
  })

  it('lists the users a subdomain uses, and reads one user and one management account by id', () => {
    expect(typesOf('Subdomain')['databaseUsers']).toBe('[AppDatabaseUser!]!')

    const queries = schema.getQueryType()?.getFields() ?? {}

    expect(queries['appDatabaseUser']?.type.toString()).toBe('AppDatabaseUser!')
    expect(queries['dbAccount']?.type.toString()).toBe('DbAccount!')
    expect(queries['appDatabaseUser']?.args.map((argument) => `${argument.name}: ${argument.type.toString()}`)).toEqual([
      'id: ID!'
    ])
    expect(queries['dbAccount']?.args.map((argument) => `${argument.name}: ${argument.type.toString()}`)).toEqual(['id: ID!'])
  })

  it('has the operations on a database, on a user and on the links', () => {
    const mutations = schema.getMutationType()?.getFields() ?? {}
    const signature = (name: string) =>
      `${mutations[name]?.args.map((argument) => `${argument.name}: ${argument.type.toString()}`).join(', ')} -> ${mutations[name]?.type.toString()}`

    expect(signature('createAppDatabase')).toBe('input: AppDatabaseInput! -> AppDatabase!')
    expect(signature('updateAppDatabase')).toBe('id: ID!, input: AppDatabaseUpdateInput! -> AppDatabase!')
    expect(signature('deleteAppDatabase')).toBe('id: ID! -> Boolean!')
    expect(signature('createAppDatabaseUser')).toBe('input: AppDatabaseUserInput! -> AppDatabaseUser!')
    expect(signature('updateAppDatabaseUser')).toBe('id: ID!, input: AppDatabaseUserUpdateInput! -> AppDatabaseUser!')
    expect(signature('deleteAppDatabaseUser')).toBe('id: ID! -> Boolean!')
    expect(signature('linkSubdomainDatabaseUser')).toBe('idSubdomain: ID!, idAppDatabaseUser: ID! -> Boolean!')
    expect(signature('unlinkSubdomainDatabaseUser')).toBe('idSubdomain: ID!, idAppDatabaseUser: ID! -> Boolean!')
  })
})

describe('the audit log schema', () => {
  const schema = buildSchema(MODULES)
  const typesOf = (name: string) =>
    Object.fromEntries(
      Object.entries(
        (schema.getType(name) as { getFields(): Record<string, { type: { toString(): string } }> }).getFields()
      ).map(([field, definition]) => [field, definition.type.toString()])
    )

  it('answers a row with the detail as an object, and a page with the total', () => {
    expect(typesOf('AuditEvent')).toEqual({
      id: 'ID!',
      occurredAt: 'String!',
      action: 'String!',
      entityType: 'String',
      entityId: 'String',
      ip: 'String',
      userAgent: 'String',
      detail: 'JSONObject!'
    })
    expect(typesOf('AuditEventPage')).toEqual({ items: '[AuditEvent!]!', total: 'Int!' })
  })

  it('filters by action, entity, a range of days and the columns of the table, every one of them optional', () => {
    expect(typesOf('AuditEventFilter')).toEqual({
      actions: '[String!]',
      entityType: 'String',
      entityId: 'String',
      from: 'String',
      to: 'String',
      action: 'String',
      about: 'String',
      ip: 'String',
      occurredAt: 'DayRange'
    })
  })

  it('is read only: two queries, a limit of 50 by default, and no mutation', () => {
    const queries = schema.getQueryType()?.getFields() ?? {}

    expect(queries['auditEvents']?.type.toString()).toBe('AuditEventPage!')
    expect(
      queries['auditEvents']?.args.map(
        (argument) => `${argument.name}: ${argument.type.toString()} = ${String(defaultOf(argument))}`
      )
    ).toEqual([
      'filter: AuditEventFilter = undefined',
      'sort: [AuditEventSort!] = undefined',
      'limit: Int = 50',
      'offset: Int = 0'
    ])
    expect(
      Object.entries(
        (
          schema.getType('AuditEventSort') as unknown as { getFields(): Record<string, { type: { toString(): string } }> }
        ).getFields()
      ).map(([field, definition]) => `${field}: ${definition.type.toString()}`)
    ).toEqual(['field: AuditEventSortField!', 'direction: SortDirection!'])
    expect(
      (schema.getType('AuditEventSortField') as unknown as { getValues(): { name: string }[] })
        .getValues()
        .map((value) => value.name)
    ).toEqual(['OCCURRED_AT', 'ACTION', 'ENTITY', 'IP'])
    expect(queries['auditActions']?.type.toString()).toBe('[String!]!')
    expect(queries['auditActions']?.args).toEqual([])
    expect(Object.keys(schema.getMutationType()?.getFields() ?? {}).filter((name) => /audit/iu.test(name))).toEqual([])
  })
})

describe('the statistics schema', () => {
  const schema = buildSchema(MODULES)
  const typesOf = (name: string) =>
    Object.fromEntries(
      Object.entries(
        (schema.getType(name) as { getFields(): Record<string, { type: { toString(): string } }> }).getFields()
      ).map(([field, definition]) => [field, definition.type.toString()])
    )

  it('answers the dashboard as one object: counts, a list per engine, a grid of databases, the expiry windows and the revenue', () => {
    expect(typesOf('GlobalStats')).toEqual({
      clients: 'ClientCounts!',
      domains: 'Int!',
      subdomains: 'Int!',
      services: 'Int!',
      datacenters: 'Int!',
      instances: '[EngineInstanceStats!]!',
      appDatabases: '[AppDatabaseStats!]!',
      expiry: 'ExpiryStats!',
      revenue: 'RevenueStats!',
      staleCredentials: 'StaleCredentialStats!'
    })
    expect(typesOf('ClientCounts')).toEqual({ active: 'Int!', archived: 'Int!' })
    expect(typesOf('EngineInstanceStats')).toEqual({ engine: 'DbEngine!', instances: 'Int!', nodes: 'Int!' })
    expect(typesOf('AppDatabaseStats')).toEqual({
      engine: 'DbEngine!',
      environment: 'Environment',
      databases: 'Int!',
      users: 'Int!'
    })
    expect(typesOf('ExpiryStats')).toEqual({ expired: 'Int!', within30Days: 'Int!', within60Days: 'Int!', within90Days: 'Int!' })
  })

  it('counts the old secrets in all and by purpose, a purpose being an enum stored as the library spells it', () => {
    const purposes = (schema.getType('SecretPurpose') as unknown as { getValues(): { name: string; value: unknown }[] })
      .getValues()
      .map((value) => [value.name, value.value])

    expect(typesOf('StaleCredentialStats')).toEqual({ total: 'Int!', byPurpose: '[StaleCredentialPurposeStats!]!' })
    expect(typesOf('StaleCredentialPurposeStats')).toEqual({ purpose: 'SecretPurpose!', count: 'Int!' })
    expect(purposes).toEqual([
      ['DB_ACCOUNT_PASSWORD', 'db_account.password'],
      ['APP_DATABASE_USER_PASSWORD', 'app_database_user.password'],
      ['SSH_USER_PASSWORD', 'ssh_user.password'],
      ['SSH_USER_OTP', 'ssh_user.otp'],
      ['SSH_KEY_PRIVATE_KEY', 'ssh_key.private_key'],
      ['SSH_KEY_PASSPHRASE', 'ssh_key.passphrase'],
      ['SSH_KEY_PIN', 'ssh_key.pin'],
      ['SERVICE_CREDENTIAL_SECRET', 'service_credential.secret'],
      ['SSH_IDENTITY_PRIVATE_KEY', 'ssh_identity.private_key'],
      ['SSH_IDENTITY_PASSPHRASE', 'ssh_identity.passphrase'],
      ['SSH_IDENTITY_PIN', 'ssh_identity.pin'],
      ['DATACENTER_PROVIDER_PASSWORD', 'datacenter_provider.password'],
      ['SYSTEM_USER_PASSWORD', 'system_user.password']
    ])
  })

  it('keeps money in cents as a Float, so a large sum cannot overflow an Int', () => {
    expect(typesOf('RevenueStats')).toEqual({
      yearlyCents: 'Float!',
      oneOffCents: 'Float!',
      byRegistrar: '[RegistrarRevenue!]!',
      topClients: '[ClientRevenue!]!'
    })
    expect(typesOf('RegistrarRevenue')).toEqual({
      id: 'ID!',
      name: 'String!',
      domains: 'Int!',
      yearlyCents: 'Float!',
      oneOffCents: 'Float!'
    })
    expect(typesOf('ClientRevenue')).toEqual({ id: 'ID!', legalName: 'String!', yearlyCents: 'Float!', oneOffCents: 'Float!' })
  })

  it('answers a client and an engine', () => {
    expect(typesOf('ClientStats')).toEqual({
      domains: 'Int!',
      subdomains: 'Int!',
      services: 'Int!',
      notes: 'Int!',
      appDatabases: '[AppDatabaseStats!]!',
      yearlyCents: 'Float!',
      oneOffCents: 'Float!',
      nextExpiry: 'NextExpiry'
    })
    expect(typesOf('NextExpiry')).toEqual({
      domainId: 'ID!',
      domainName: 'String!',
      expiresOn: 'String!',
      daysToExpiry: 'Int!'
    })
    expect(typesOf('EngineStats')).toEqual({
      engine: 'DbEngine!',
      instances: 'Int!',
      nodes: 'Int!',
      datacenters: 'Int!',
      accounts: 'Int!',
      clients: 'Int!',
      versions: '[EngineVersionStats!]!',
      appDatabases: '[AppDatabaseStats!]!'
    })
    expect(typesOf('EngineVersionStats')).toEqual({ version: 'String', instances: 'Int!' })
  })

  it('has three read-only queries: no argument for the dashboard, an id for a client, an engine for an engine', () => {
    const queries = schema.getQueryType()?.getFields() ?? {}
    const args = (name: string) => (queries[name]?.args ?? []).map((argument) => `${argument.name}: ${argument.type.toString()}`)

    expect(queries['globalStats']?.type.toString()).toBe('GlobalStats!')
    expect(args('globalStats')).toEqual([])
    expect(queries['clientStats']?.type.toString()).toBe('ClientStats!')
    expect(args('clientStats')).toEqual(['id: ID!'])
    expect(queries['engineStats']?.type.toString()).toBe('EngineStats!')
    expect(args('engineStats')).toEqual(['engine: DbEngine!'])
    expect(Object.keys(schema.getMutationType()?.getFields() ?? {}).filter((name) => /stat/iu.test(name))).toEqual([])
  })
})
