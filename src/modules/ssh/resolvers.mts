import { listSshAddresses, setSshAddresses } from './addressResolvers.mts'
import { deleteSshEndpoint, getSshEndpoint, listSshJumps, setSshEndpoint } from './endpointResolvers.mts'
import { addSshHostKey, deleteSshHostKey, listSshHostKeys } from './hostKeyResolvers.mts'
import {
  createSshIdentity,
  deleteSshIdentity,
  getSshIdentity,
  listSshIdentities,
  setSshUserIdentities,
  updateSshIdentity
} from './identityResolvers.mts'
import { listSshJumpUsers } from './jumpResolvers.mts'
import { createSshKey, deleteSshKey, updateSshKey } from './keyResolvers.mts'
import { knockServer } from './knockResolver.mts'
import {
  createSshUser,
  deleteSshUser,
  listSshKeys,
  listSshLogins,
  listSshUsers,
  listUserIdentities,
  updateSshUser
} from './userResolvers.mts'

export const resolvers = {
  Query: { sshJumpUsers: listSshJumpUsers, sshIdentities: listSshIdentities, sshIdentity: getSshIdentity },
  Mutation: {
    setSshEndpoint,
    deleteSshEndpoint,
    createSshUser,
    updateSshUser,
    deleteSshUser,
    createSshKey,
    updateSshKey,
    deleteSshKey,
    setSshAddresses,
    addSshHostKey,
    deleteSshHostKey,
    createSshIdentity,
    updateSshIdentity,
    deleteSshIdentity,
    setSshUserIdentities,
    knockServer
  },
  Server: {
    sshEndpoint: getSshEndpoint,
    sshUsers: listSshUsers,
    sshAddresses: listSshAddresses,
    sshHostKeys: listSshHostKeys
  },
  SshEndpoint: { jumps: listSshJumps },
  SshUser: { logins: listSshLogins, keys: listSshKeys, identities: listUserIdentities }
}
