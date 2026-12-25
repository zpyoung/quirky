import { pairedClientContentBudget } from '../remote-content-budget'
import { defineMethod } from '../core'
import {
  TerminalArtifactFile,
  TerminalArtifactFileChunk,
  TerminalArtifactFileWrite
} from '../../../../shared/rpc-contract/files-terminal-artifact-params'

export const FILE_TERMINAL_ARTIFACT_METHODS = [
  defineMethod({
    name: 'files.readTerminalArtifact',
    permission: 'workspace',
    params: TerminalArtifactFile,
    handler: async (params, { runtime, clientId }) =>
      runtime.readTerminalArtifactFile(
        params.worktree,
        params.grantId,
        params.absolutePath,
        clientId
      )
  }),
  defineMethod({
    name: 'files.readTerminalArtifactPreview',
    permission: 'workspace',
    params: TerminalArtifactFile,
    handler: async (params, { runtime, clientId, clientKind, caller, requestId }) => {
      const budget = pairedClientContentBudget({ caller, clientKind, requestId })
      return budget === undefined
        ? runtime.readTerminalArtifactPreview(
            params.worktree,
            params.grantId,
            params.absolutePath,
            clientId
          )
        : runtime.readTerminalArtifactPreview(
            params.worktree,
            params.grantId,
            params.absolutePath,
            clientId,
            budget
          )
    }
  }),
  defineMethod({
    name: 'files.statTerminalArtifact',
    permission: 'workspace',
    params: TerminalArtifactFile,
    handler: async (params, { runtime, clientId }) =>
      runtime.statTerminalArtifact(params.worktree, params.grantId, params.absolutePath, clientId)
  }),
  defineMethod({
    name: 'files.readTerminalArtifactChunk',
    permission: 'workspace',
    params: TerminalArtifactFileChunk,
    handler: async (params, { runtime, clientId }) =>
      runtime.readTerminalArtifactChunk(
        params.worktree,
        params.grantId,
        params.absolutePath,
        params.offset,
        params.length,
        clientId
      )
  }),
  defineMethod({
    name: 'files.writeTerminalArtifact',
    permission: 'workspace',
    params: TerminalArtifactFileWrite,
    handler: async (params, { runtime, clientId, clientKind }) =>
      runtime.writeTerminalArtifactFile(
        params.worktree,
        params.grantId,
        params.absolutePath,
        params.content,
        clientId,
        // Why: desktops check encoding before sending and may convert on request; phones do neither.
        clientKind === 'mobile'
      )
  })
]
