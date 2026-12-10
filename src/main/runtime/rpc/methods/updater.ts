import { defineMethod } from '../core'
import {
  checkRemoteServerUpdater,
  downloadRemoteServerUpdater,
  getRemoteServerUpdaterSnapshot,
  installRemoteServerUpdater
} from '../../remote-server-updater'
import { UpdaterCheckParams } from '../../../../shared/rpc-contract/updater-params'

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
    handler: (params, { runtime, clientKind }) =>
      checkRemoteServerUpdater(runtime.getRuntimeId(), clientKind === 'mobile' ? undefined : params)
  }),
  defineMethod({
    name: 'updater.download',
    permission: 'host-admin',
    params: null,
    handler: (_params, { runtime }) => downloadRemoteServerUpdater(runtime.getRuntimeId())
  }),
  defineMethod({
    name: 'updater.install',
    permission: 'host-admin',
    params: null,
    handler: (_params, { runtime }) => installRemoteServerUpdater(runtime.getRuntimeId())
  })
]
