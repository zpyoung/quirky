// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { AvatarLogEntry } from '../../../../../shared/avatar/avatar-types'
import { TERMINAL_HOST_CAP_HINT } from '../../../../../shared/terminal-spawn-error-copy'
import { makeWorktree } from '../../workspace-cleanup/workspace-cleanup-presentation-fixtures'
import { AvatarActionRow } from './AvatarActionRow'

// ids and words copied from the user's chat after they approved the ShopScout launch
const SHOPSCOUT_WORKTREE =
  '4d49ca4f-daa7-4c0b-bf17-453fa6bc7f6d::/Users/zpyoung/.workday-copy/home/quirky/workspaces/workday-shopscout/wrk6-27-never-show-again'
const PANDO_FOLDER =
  '063effe4-25f2-4b0c-b3a5-4eeebccb867a::/Users/zpyoung/.workday-copy/projects/workday-pando'

function launchEntry(worktreeId: string, body: Record<string, unknown>): AvatarLogEntry {
  return {
    seq: 1,
    id: 'log-1',
    at: new Date(2026, 11, 23, 23, 17).getTime(),
    kind: 'action',
    target: { kind: 'worktree', id: worktreeId, hostId: 'local', repoId: null },
    body: { verb: 'agent.launch', method: 'agent.launch', host: 'local', ...body }
  }
}

function rowText(entry: AvatarLogEntry): string {
  const { getByRole } = render(<AvatarActionRow entry={entry} />)
  return getByRole('status').textContent ?? ''
}

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('AvatarActionRow', () => {
  it('says a launch refused at the terminal limit did not happen, and why', () => {
    const text = rowText(
      launchEntry(SHOPSCOUT_WORKTREE, { failed: 'runtime_error', reason: TERMINAL_HOST_CAP_HINT })
    )
    expect(text).toContain("Couldn't start an agent · wrk6-27-never-show-again")
    expect(text).toContain(TERMINAL_HOST_CAP_HINT)
    expect(text).not.toContain('Started an agent')
    expect(text).not.toContain('runtime_error')
    expect(text).not.toContain('4d49ca4f')
  })

  it('still opens a failure saved with only its code', () => {
    const text = rowText(launchEntry(SHOPSCOUT_WORKTREE, { failed: 'runtime_error' }))
    expect(text).toContain("Couldn't start an agent · wrk6-27-never-show-again")
    expect(text).toContain('failed: runtime_error')
  })

  it('names a folder workspace by its folder, not its id', () => {
    const text = rowText(launchEntry(PANDO_FOLDER, {}))
    expect(text).toContain('Started an agent · workday-pando')
    expect(text).not.toContain('063effe4')
  })

  it('uses the name the sidebar shows when the workspace is loaded', () => {
    useAppStore.setState({
      worktreesByRepo: {
        '4d49ca4f-daa7-4c0b-bf17-453fa6bc7f6d': [
          makeWorktree({
            id: SHOPSCOUT_WORKTREE,
            repoId: '4d49ca4f-daa7-4c0b-bf17-453fa6bc7f6d',
            displayName: 'Never show again'
          })
        ]
      }
    })
    expect(rowText(launchEntry(SHOPSCOUT_WORKTREE, {}))).toContain(
      'Started an agent · Never show again'
    )
  })
})
