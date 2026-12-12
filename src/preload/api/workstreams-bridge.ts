import { ipcRenderer } from 'electron'
import {
  PIPELINES_CHANGED_CHANNEL,
  WORKSTREAMS_CHANGED_CHANNEL,
  type WorkstreamsBridge
} from '../../shared/fork-workstreams/workstreams-bridge-contract'
import { runtimeApi } from './runtime-bridge'

async function call<TResult>(method: string, params: unknown): Promise<TResult> {
  const response = await runtimeApi.call({ method, params })
  if (!response.ok) {
    // the stable code and the workstream code (in data.reason) let the UI branch on the refusal
    throw Object.assign(new Error(response.error.message), {
      code: response.error.code,
      data: response.error.data
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: IPC boundary; response.result is unknown and each bridge method names the result type of the workstream.* RPC it calls.
  return response.result as TResult
}

export const workstreamsApi: WorkstreamsBridge = {
  list: (params) => call('workstream.list', params),
  get: (params) => call('workstream.get', params),
  readDoc: (params) => call('workstream.readDoc', params),
  create: (params) => call('workstream.create', params),
  updateSettings: (params) => call('workstream.updateSettings', params),
  attachMember: (params) => call('workstream.attachMember', params),
  detachMember: (params) => call('workstream.detachMember', params),
  todoAdd: (params) => call('workstream.todoAdd', params),
  todoUpdate: (params) => call('workstream.todoUpdate', params),
  todoReorder: (params) => call('workstream.todoReorder', params),
  closePreview: (params) => call('workstream.closePreview', params),
  closeCommit: (params) => call('workstream.closeCommit', params),
  reopen: (params) => call('workstream.reopen', params),
  escalationAnswer: (params) => call('workstream.escalationAnswer', params),
  decisionList: (params) => call('workstream.decisionList', params),
  decisionAnswer: (params) => call('workstream.decisionAnswer', params),
  decisionReopen: (params) => call('workstream.decisionReopen', params),
  ruleAdd: (params) => call('workstream.ruleAdd', params),
  ruleRemove: (params) => call('workstream.ruleRemove', params),
  setLiaisonEnabled: (params) => call('workstream.setLiaisonEnabled', params),
  summaryMarkSeen: (params) => call('workstream.summaryMarkSeen', params),
  onChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { id: string }): void =>
      callback(payload)
    ipcRenderer.on(WORKSTREAMS_CHANGED_CHANNEL, handler)
    return () => ipcRenderer.removeListener(WORKSTREAMS_CHANGED_CHANNEL, handler)
  },
  pipelineList: (params) => call('pipeline.list', params ?? {}),
  pipelineStageSkills: () => call('pipeline.stageSkills', {}),
  pipelineGet: (params) => call('pipeline.get', params),
  pipelineSaveYaml: (params) => call('pipeline.saveYaml', params),
  pipelineSaveDefinition: (params) => call('pipeline.saveDefinition', params),
  pipelineCreate: (params) => call('pipeline.create', params),
  pipelineApply: (params) => call('workstream.pipelineApply', params),
  pipelineSwitch: (params) => call('workstream.pipelineSwitch', params),
  stageShow: (params) => call('workstream.stageShow', params),
  stageAdvance: (params) => call('workstream.stageAdvance', params),
  stageSkipRequest: (params) => call('workstream.stageSkipRequest', params),
  stageVeto: (params) => call('workstream.stageVeto', params),
  oneOffPreflight: (params) => call('workstream.oneOffPreflight', params),
  oneOffStart: (params) => call('workstream.oneOffStart', params),
  oneOffStop: (params) => call('workstream.oneOffStop', params),
  oneOffList: (params) => call('workstream.oneOffList', params),
  onPipelinesChanged: (callback) => {
    const handler = (): void => callback()
    ipcRenderer.on(PIPELINES_CHANGED_CHANNEL, handler)
    return () => ipcRenderer.removeListener(PIPELINES_CHANGED_CHANNEL, handler)
  }
}
