import {
  createAppDatabase,
  deleteAppDatabase,
  instanceOfDatabase,
  listAppDatabases,
  updateAppDatabase
} from './databaseResolvers.mts'
import {
  databaseUsersOfSubdomain,
  linkSubdomainDatabaseUser,
  subdomainsOfDatabase,
  subdomainsOfUser,
  unlinkSubdomainDatabaseUser
} from './linkResolvers.mts'
import {
  createAppDatabaseUser,
  databaseOfUser,
  deleteAppDatabaseUser,
  getAppDatabaseUser,
  updateAppDatabaseUser,
  usersOfDatabase
} from './userResolvers.mts'

export const resolvers = {
  Query: { appDatabaseUser: getAppDatabaseUser },
  Mutation: {
    createAppDatabase,
    updateAppDatabase,
    deleteAppDatabase,
    createAppDatabaseUser,
    updateAppDatabaseUser,
    deleteAppDatabaseUser,
    linkSubdomainDatabaseUser,
    unlinkSubdomainDatabaseUser
  },
  DbInstance: { appDatabases: listAppDatabases },
  AppDatabase: { users: usersOfDatabase, instance: instanceOfDatabase, subdomains: subdomainsOfDatabase },
  AppDatabaseUser: { appDatabase: databaseOfUser, subdomains: subdomainsOfUser },
  Subdomain: { databaseUsers: databaseUsersOfSubdomain }
}
