import { describe, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../shared/constants'
import type { WorkspaceSessionState } from '../../../shared/workspace-session-state-types'
import {
  admitPaneToSession,
  applyCommandToSession,
  withdrawPaneFromSession
} from './terminal-pane-admission'
import { loadPaneAdmissionSlice } from './pane-admission-slice'

const A = 'repo::/work/a'
const B = 'repo::/work/b'
const C = 'repo::/work/c'
const FIRST = '10000000-0000-4000-8000-000000000001'
const SECOND = '10000000-0000-4000-8000-000000000002'
const THIRD = '10000000-0000-4000-8000-000000000003'

function withPane(
  session: WorkspaceSessionState,
  workspace: string,
  tabId: string,
  leafId: string
) {
  const created = applyCommandToSession('local', session, {
    type: 'createTerminalTab',
    workspace,
    tabId,
    leafId
  })
  if (!created.session) {
    throw new Error('fixture pane could not be created')
  }
  return created.session
}

describe('pane admission workspace slice', () => {
  it('loads the target without unrelated pane records and leaves their legacy rows untouched', () => {
    const filled = withPane(
      withPane(getDefaultWorkspaceSession(), A, 'first', FIRST),
      B,
      'second',
      SECOND
    )
    const unrelatedRows = [filled.tabsByWorktree[B]![0]!, filled.tabsByWorktree[B]![0]!]
    filled.tabsByWorktree[B] = unrelatedRows
    const borrowed = loadPaneAdmissionSlice('local', filled, {
      workspace: A,
      tabId: 'new',
      leaves: [THIRD]
    })
    expect(Object.keys(borrowed?.loaded.layout.workspaces ?? {})).toEqual([A])
    const created = admitPaneToSession('local', filled, {
      type: 'createTerminalTab',
      workspace: A,
      tabId: 'new',
      leafId: THIRD
    })
    expect(created.value).toBe('admitted')
    expect(created.session?.tabsByWorktree[A].map(({ id }) => id)).toContain('new')
    expect(created.session?.tabsByWorktree[B]).toBe(unrelatedRows)
    expect(created.session?.terminalLayoutsByTabId.second).toBe(
      filled.terminalLayoutsByTabId.second
    )
  })

  it('loads both holders of a copied terminal row so closing it cannot leave a resurrectable copy', () => {
    const filled = withPane(
      withPane(withPane(getDefaultWorkspaceSession(), A, 'first', FIRST), B, 'second', SECOND),
      C,
      'third',
      THIRD
    )
    filled.tabsByWorktree[B]!.push({ ...filled.tabsByWorktree[A]![0]!, worktreeId: B })
    const borrowed = loadPaneAdmissionSlice('local', filled, {
      workspace: A,
      tabId: 'first',
      leaves: [FIRST]
    })
    expect(Object.keys(borrowed?.loaded.layout.workspaces ?? {})).toEqual([A, B])
    const removed = withdrawPaneFromSession('local', filled, {
      type: 'closePane',
      workspace: A,
      tabId: 'first',
      leafId: FIRST
    })
    expect(removed.value).toBeNull()
    expect(removed.session?.tabsByWorktree[B].map(({ id }) => id)).toEqual(['second'])
    expect(removed.session?.terminalLayoutsByTabId.first).toBeUndefined()
    expect(removed.session?.tabsByWorktree[C]).toBe(filled.tabsByWorktree[C])
  })
})
