import type { LayoutApplyReply } from '../../shared/workspace-layout/workspace-layout-command-types'
import { loadWorkspaceLayoutWithoutReport } from '../../shared/workspace-layout/workspace-layout-load'
import { nameBasedLoadContext } from '../../shared/workspace-layout/workspace-layout-minted-ids'
import { emptySession } from '../../shared/workspace-layout/workspace-layout-session.test-fixture'
import {
  admitPaneToSession,
  applyCommandToSession
} from '../persistence/terminal-topology/terminal-pane-admission'
import { openEditorFileThroughLayoutOwner } from '../runtime/files/editor-open-through-layout-owner'
import type { WindowLayoutCommand } from '../runtime/runtime-layout-apply'
import { newTabIn } from '../runtime/runtime-terminal-spawn-placement'
import type { WorkspaceTabsRuntime } from './plugin-workspace-tabs-owner'

/** The real tab layout rules over a session in memory. A terminal gets its pane but no shell. */
export function workspaceTabLayout() {
  const layout = { session: emptySession() }
  const apply = async (command: WindowLayoutCommand): Promise<LayoutApplyReply> => {
    if (command.type === 'renameTabs') {
      throw new Error('unexpected rename')
    }
    const change = applyCommandToSession('local', layout.session, command)
    layout.session = change.session ?? layout.session
    return change.value
  }
  const runtime: WorkspaceTabsRuntime = {
    workspaceTabRecords: () =>
      loadWorkspaceLayoutWithoutReport('local', layout.session, nameBasedLoadContext()),
    openEditorTabInBackground: (worktreeId, file, tabId) =>
      openEditorFileThroughLayoutOwner(
        {
          applyLayoutCommand: apply,
          groupFor: () => undefined,
          openInWindow: () => {
            throw new Error('not_owned')
          }
        },
        { worktreeId, ...file },
        tabId
      ),
    createTerminal: async (selector, options) => {
      const workspace = selector.replace(/^id:/, '')
      const { tabId, leafId } = options
      const { placement } = newTabIn(options)
      const title = placement.kind === 'new-tab' ? placement.row?.customTitle : null
      const change = admitPaneToSession('local', layout.session, {
        type: 'createTerminalTab',
        workspace,
        tabId,
        leafId,
        ...(title ? { title } : {})
      })
      if (change.value === 'tab_closed') {
        throw new Error(change.value)
      }
      layout.session = change.session ?? layout.session
      return change.value === 'exists' ? { isReattach: true } : {}
    }
  }
  return { layout, apply, runtime }
}
