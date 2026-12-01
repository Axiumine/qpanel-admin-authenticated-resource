import { deleteSshEndpoint, getSshEndpoint, listSshJumps, setSshEndpoint } from './endpointResolvers.mts'
import { listSshJumpUsers } from './jumpResolvers.mts'
import { createSshKey, deleteSshKey, updateSshKey } from './keyResolvers.mts'
import { createSshUser, deleteSshUser, listSshKeys, listSshLogins, listSshUsers, updateSshUser } from './userResolvers.mts'

export const resolvers = {
  Query: { sshJumpUsers: listSshJumpUsers },
  Mutation: {
    setSshEndpoint,
    deleteSshEndpoint,
    createSshUser,
    updateSshUser,
    deleteSshUser,
    createSshKey,
    updateSshKey,
    deleteSshKey
  },
  Server: { sshEndpoint: getSshEndpoint, sshUsers: listSshUsers },
  SshEndpoint: { jumps: listSshJumps },
  SshUser: { logins: listSshLogins, keys: listSshKeys }
}
