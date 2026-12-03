// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/hooks/useDetectedAgents', () => ({ useDetectedAgents: () => ({ detectedIds: [] }) }))
vi.mock('./use-issue-project-sessions', () => ({ useIssueProjectSessions: () => [] }))
vi.mock('@/runtime/runtime-issues-client', () => ({ issuesGet: () => new Promise(() => {}) }))

import { useAppStore } from '@/store'
import { issuesTargetKey } from '@/store/slices/issues'
import type { IssueRecord } from '../../../../shared/issues/issue-types'
import { IssueStartWorkDialog } from './IssueStartWorkDialog'

const issue = {
  uid: 'uid-1',
  id: 'QRK-5',
  projectKey: 'folder:/work/notes',
  title: 'Cover the dialog',
  status: 'todo',
  filedBy: { kind: 'human' },
  workedBy: null,
  location: null,
  labels: [],
  relations: [],
  linkedWork: [],
  aliases: [],
  description: ''
} as unknown as IssueRecord

function openDialog(environmentId: string | undefined): ReturnType<typeof vi.fn> {
  const target = { project: issue.projectKey }
  const key = issuesTargetKey(environmentId, target)
  const openModal = vi.fn()
  useAppStore.setState({
    openModal,
    retainIssuesTarget: () => ({ key, release: () => {} }),
    issueStartWorkRequest: { issueId: issue.id, targetKey: key },
    issuesTargets: {
      // SAFETY: only the fields the dialog reads are populated
      [key]: { key, environmentId, target, issues: [issue] } as never
    }
  })
  return openModal
}

function installBridge(present: boolean): void {
  const noop = (): void => {}
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: present ? { workstreams: { list: noop, get: noop, onChanged: noop } } : {}
  })
}

describe('IssueStartWorkDialog Start workstream button', () => {
  beforeEach(() => installBridge(true))
  afterEach(() => {
    cleanup()
    useAppStore.setState({ issueStartWorkRequest: null, issuesTargets: {} })
  })

  it('opens the new-workstream modal seeded with the issue and closes the dialog', () => {
    const openModal = openDialog(undefined)
    render(<IssueStartWorkDialog />)
    fireEvent.click(screen.getByRole('button', { name: 'Start workstream' }))
    expect(openModal).toHaveBeenCalledWith('new-workstream', {
      quirkyIssue: { id: 'QRK-5', title: 'Cover the dialog', status: 'todo' }
    })
    expect(useAppStore.getState().issueStartWorkRequest).toBeNull()
  })

  it('is hidden for a paired host, whose issue this host cannot resolve', () => {
    openDialog('env-1')
    render(<IssueStartWorkDialog />)
    expect(screen.queryByRole('button', { name: 'Start workstream' })).toBeNull()
  })

  it('is hidden when the window exposes no workstreams bridge', () => {
    installBridge(false)
    openDialog(undefined)
    render(<IssueStartWorkDialog />)
    expect(screen.queryByRole('button', { name: 'Start workstream' })).toBeNull()
  })
})
