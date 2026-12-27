import { accountModule } from '../modules/account/index.mts'
import { appDatabaseModule } from '../modules/appDatabase/index.mts'
import { auditModule } from '../modules/audit/index.mts'
import { clientModule } from '../modules/client/index.mts'
import { datacenterModule } from '../modules/datacenter/index.mts'
import { datacenterProviderModule } from '../modules/datacenterProvider/index.mts'
import { dbAccountModule } from '../modules/dbAccount/index.mts'
import { dbInstanceModule } from '../modules/dbInstance/index.mts'
import { domainModule } from '../modules/domain/index.mts'
import { gpuModule } from '../modules/gpu/index.mts'
import { isoImageModule } from '../modules/isoImage/index.mts'
import { pageNoteModule } from '../modules/pageNote/index.mts'
import { registrarModule } from '../modules/registrar/index.mts'
import { secretModule } from '../modules/secret/index.mts'
import { serverModule } from '../modules/server/index.mts'
import { serviceModule } from '../modules/service/index.mts'
import { serviceCredentialModule } from '../modules/serviceCredential/index.mts'
import { sessionModule } from '../modules/session/index.mts'
import { sshModule } from '../modules/ssh/index.mts'
import { statsModule } from '../modules/stats/index.mts'
import { subdomainModule } from '../modules/subdomain/index.mts'
import { systemUserModule } from '../modules/systemUser/index.mts'
import type { GraphQLModule } from './module.mts'

/**
 * Every domain module of the service, in the order their type definitions are merged. Adding a domain is one import and
 * one line here (README, "Adding a domain module").
 */
export const MODULES: readonly GraphQLModule[] = [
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
]
