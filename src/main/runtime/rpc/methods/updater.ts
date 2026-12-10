import { defineMethod } from '../core'
import {
  checkRemoteServerUpdater,
  downloadRemoteServerUpdater,
  getRemoteServerUpdaterSnapshot,
  installRemoteServerUpdater
} from '../../remote-server-updater'
import { UpdaterCheckParams } from '../../../../shared/rpc-contract/updater-params'
import { assertMobileMaintenanceAllowed } from '../mobile-maintenance-authority'

export const UPDATER_METHODS = [
  defineMethod({
    name: 'updater.getStatus',
    permission: 'workspace',
    params: null,
    handler: (_params, { runtime }) => getRemoteServerUpdaterSnapshot(runtime.getRuntimeId())
  }),
  defineMethod({
    name: 'updater.check',
    permission: 'host-admin',
    params: UpdaterCheckParams,
    handler: (params, context) => {
      assertMobileMaintenanceAllowed(context)
      return checkRemoteServerUpdater(
        context.runtime.getRuntimeId(),
        context.clientKind === 'mobile' ? undefined : params
      )
    }
  }),
  defineMethod({
    name: 'updater.download',
    permission: 'host-admin',
    params: null,
    handler: (_params, context) => {
      assertMobileMaintenanceAllowed(context)
      return downloadRemoteServerUpdater(context.runtime.getRuntimeId())
    }
  }),
  defineMethod({
    name: 'updater.install',
    permission: 'host-admin',
    params: null,
    handler: (_params, context) => {
      assertMobileMaintenanceAllowed(context)
      return installRemoteServerUpdater(context.runtime.getRuntimeId())
    }
  })
]
