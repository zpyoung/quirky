import {
  workstreamCloseCommitResult,
  workstreamClosePreviewResult,
  workstreamGetResult,
  workstreamRuleAddResult,
  workstreamRuleRemoveResult,
  workstreamSetLiaisonEnabledResult,
  workstreamUpdateSettingsResult
} from '../../../src/shared/fork-workstreams/workstream-rpc-contract'
import { defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'

const required = { acceptance: 'require-result-or-throw', barrier: 'on-settle' } as const

export const getWorkstream = defineRpcOperation({
  ...required,
  name: 'workstream.get-for-management',
  method: 'workstream.get',
  read: rpcResultVariant('workstream', workstreamGetResult)
})

export const updateWorkstreamSettings = defineRpcOperation({
  ...required,
  name: 'workstream.updateSettings',
  method: 'workstream.updateSettings',
  read: rpcResultVariant('workstream', workstreamUpdateSettingsResult)
})

export const setWorkstreamLiaisonEnabled = defineRpcOperation({
  ...required,
  name: 'workstream.setLiaisonEnabled',
  method: 'workstream.setLiaisonEnabled',
  read: rpcResultVariant('workstream', workstreamSetLiaisonEnabledResult)
})

export const addWorkstreamRule = defineRpcOperation({
  ...required,
  name: 'workstream.ruleAdd',
  method: 'workstream.ruleAdd',
  read: rpcResultVariant('rule', workstreamRuleAddResult)
})

export const removeWorkstreamRule = defineRpcOperation({
  ...required,
  name: 'workstream.ruleRemove',
  method: 'workstream.ruleRemove',
  read: rpcResultVariant('removed', workstreamRuleRemoveResult.nullable())
})

export const previewWorkstreamClose = defineRpcOperation({
  ...required,
  name: 'workstream.closePreview',
  method: 'workstream.closePreview',
  read: rpcResultVariant('preview', workstreamClosePreviewResult)
})

export const commitWorkstreamClose = defineRpcOperation({
  ...required,
  name: 'workstream.closeCommit',
  method: 'workstream.closeCommit',
  read: rpcResultVariant('archived-workstream', workstreamCloseCommitResult)
})
