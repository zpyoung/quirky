import { TrajectoryStoreConfigureParams } from '../../../../shared/rpc-contract/trajectory-store-params'
import { defineMethod } from '../core'
import { refuseAllButLocalPerson } from '../local-person-guard'

// Loaded on first use, so an RPC table with no store user never loads the store.
const owner = async () =>
  (await import('../../../trajectory-store/trajectory-store-host')).trajectoryStoreOwner()

export const TRAJECTORY_STORE_METHODS = [
  defineMethod({
    name: 'trajectoryStore.status',
    permission: 'workspace',
    params: null,
    handler: async () => (await owner()).status()
  }),
  defineMethod({
    name: 'trajectoryStore.check',
    permission: 'host-admin',
    params: null,
    handler: async () => (await owner()).check()
  }),
  defineMethod({
    name: 'trajectoryStore.configure',
    permission: 'host-admin',
    params: TrajectoryStoreConfigureParams,
    // It names a program this host will run, so no paired client or agent may set it.
    handler: async (configuration, context) => {
      refuseAllButLocalPerson(context)
      return (await owner()).configure(configuration)
    }
  })
]
