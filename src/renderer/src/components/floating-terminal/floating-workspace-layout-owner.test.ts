import { describe, expect, it } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID as workspace } from '../../../../shared/constants'
import { applyLayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-commands'
import {
  emptyModel,
  testContext
} from '../../../../shared/workspace-layout/workspace-layout-command.test-fixture'
import {
  checkWorkspaceLayoutModelRules,
  emptyLayoutBeside
} from '../../../../shared/workspace-layout/workspace-layout-model-rules'
import { loadWorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-load'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-save'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'

function harness() {
  let model = emptyModel()
  const context = testContext()
  return {
    get model() {
      return model
    },
    apply(command: LayoutCommand) {
      const result = applyLayoutCommand(model, command, context)
      if (!result.ok) {
        throw new Error(result.code)
      }
      expect(checkWorkspaceLayoutModelRules([result.model], [model])).toEqual([])
      model = result.model
      return result.result
    }
  }
}

describe('floating original group at the layout owner', () => {
  it('splits the only tool away from Avatar and returns to the same original group on close', () => {
    const state = harness()
    const created = state.apply({ type: 'createTerminalTab', workspace })
    const original = state.model.workspaces[workspace]?.groups[0]?.id
    if (!original || !created.tabId) {
      throw new Error('Expected initial tool and group')
    }
    state.apply({
      type: 'splitGroup',
      workspace,
      tabId: created.tabId,
      besideGroupId: original,
      direction: 'right'
    })
    expect(state.model.workspaces[workspace]?.groups).toEqual([
      { id: original, tabOrder: [] },
      expect.objectContaining({ tabOrder: [created.tabId] })
    ])
    state.apply({ type: 'closeTabs', workspace, tabIds: [created.tabId] })
    expect(state.model.workspaces[workspace]?.groups).toEqual([{ id: original, tabOrder: [] }])
    expect(state.model.workspaces[workspace]?.groupLayout).toEqual({
      type: 'leaf',
      groupId: original
    })
    const saved = saveWorkspaceLayout({ ...emptyLayoutBeside(), layout: state.model })
    expect(saved.tabGroups?.[workspace]?.[0]?.id).toBe(original)
    const loaded = loadWorkspaceLayout(state.model.hostId, saved, {
      mintId: (seed) => seed,
      mintLeafId: () => 'new-leaf'
    })
    expect(loaded.layout.workspaces[workspace]?.groups).toEqual([{ id: original, tabOrder: [] }])
    expect(checkWorkspaceLayoutModelRules([loaded.layout])).toEqual([])
  })

  it('retains the original group when its final tool moves into another group', () => {
    const state = harness()
    const first = state.apply({ type: 'createTerminalTab', workspace })
    const original = state.model.workspaces[workspace]?.groups[0]?.id
    const second = state.apply({ type: 'createTerminalTab', workspace })
    if (!original || !first.tabId || !second.tabId) {
      throw new Error('Expected two tools')
    }
    const split = state.apply({
      type: 'splitGroup',
      workspace,
      tabId: second.tabId,
      besideGroupId: original,
      direction: 'right'
    })
    if (!split.groupId) {
      throw new Error('Expected tool group')
    }
    state.apply({
      type: 'moveTab',
      workspace,
      tabId: first.tabId,
      toGroupId: split.groupId,
      index: 1
    })
    expect(state.model.workspaces[workspace]?.groups).toEqual([
      { id: original, tabOrder: [] },
      { id: split.groupId, tabOrder: [second.tabId, first.tabId] }
    ])
    state.apply({ type: 'closeTabs', workspace, tabIds: [first.tabId, second.tabId] })
    expect(state.model.workspaces[workspace]?.groups).toEqual([{ id: original, tabOrder: [] }])
  })
})
