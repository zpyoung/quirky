// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeHost } from '@/components/native-chat/use-structured-agent-session-fake-host.test-support'
import type * as StructuredClient from '@/runtime/structured-agent-session-client'
import {
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_RUNTIME_CAPABILITY,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_RUNTIME_CAPABILITY,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-session-runtime-capabilities'
import type {
  PiCandidateExportView,
  PiCandidateList,
  PiCandidatePreview,
  PiCandidateView
} from '../../../../../shared/pi-candidate-checkpoint'
import { CandidateCheckpointsDialog } from './CandidateCheckpointsDialog'

vi.mock('@/runtime/structured-agent-session-client', async (importOriginal) => {
  const actual = await importOriginal<typeof StructuredClient>()
  const fake =
    await import('@/components/native-chat/use-structured-agent-session-fake-host.test-support')
  return { ...actual, ...fake.fakeStructuredSessionClient() }
})

type Answer = (method: string, params: Record<string, unknown>) => unknown

function candidateView(seq: number, overrides: Partial<PiCandidateView> = {}): PiCandidateView {
  return {
    reference: {
      version: 1,
      sessionId: 'session-1',
      workspaceId: 'workspace-1',
      objectiveRevision: 'pi-objective-v1',
      candidate: seq,
      input: 'tree-1',
      epoch: 0
    },
    at: 1_700_000_000_000 + seq,
    roles: [],
    restoredFrom: null,
    verification: null,
    recovery: { state: 'full', reasons: [] },
    ...overrides
  }
}

const PREVIEW: PiCandidatePreview = {
  ok: true,
  previewId: 'preview-1',
  reference: candidateView(2).reference,
  files: [
    {
      path: 'a.txt',
      change: 'replace',
      owner: 'pi',
      state: 'ready',
      reason: null,
      beforeDigest: 'before-a',
      afterDigest: 'after-a'
    },
    {
      path: 'b.txt',
      change: 'replace',
      owner: 'unknown',
      state: 'needs-consent',
      reason: null,
      beforeDigest: 'before-b',
      afterDigest: 'after-b'
    },
    {
      path: 'c.txt',
      change: 'remove',
      owner: 'pi',
      state: 'blocked',
      reason: 'A newer write stands there.',
      beforeDigest: 'before-c',
      afterDigest: null
    }
  ],
  diff: '-old\n+new\n',
  diffTruncated: false,
  losses: ['a.txt', 'b.txt'],
  outstanding: ['b.txt'],
  recovery: { state: 'full', reasons: [] }
}

const EXPORT_VIEW: PiCandidateExportView = {
  id: 'export-1',
  candidate: 2,
  path: '/tmp/quirky-pi-candidate-export-x/workspace',
  at: 1_700_000_000_100,
  cleanedAt: null
}

function listOf(candidates: PiCandidateView[]): PiCandidateList {
  return { candidates, restores: [], epoch: 0 }
}

function show(
  options: {
    candidates?: PiCandidateView[]
    exports?: PiCandidateExportView[]
    answer?: Answer
    capabilities?: readonly string[]
  } = {}
): ReturnType<typeof render> {
  const candidates = options.candidates ?? [candidateView(1, { roles: ['baseline'] })]
  fakeHost.start({
    capabilities: options.capabilities ?? [
      AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
      AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_RUNTIME_CAPABILITY
    ],
    answer: (method, params) => {
      const answered = options.answer?.(method, params)
      if (answered !== undefined) {
        return answered
      }
      if (method === 'agentSession.candidateCheckpoints') {
        return listOf(candidates)
      }
      if (method === 'agentSession.candidateCheckpointExports') {
        return { exports: options.exports ?? [] }
      }
      return undefined
    }
  })
  const capabilities = options.capabilities ?? [
    AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
    AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_RUNTIME_CAPABILITY
  ]
  return render(
    <CandidateCheckpointsDialog
      target={{ kind: 'local' }}
      sessionId="session-1"
      supportsExport={true}
      objectiveSupport={
        capabilities.includes(AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_RUNTIME_CAPABILITY)
          ? 'supported'
          : 'unsupported'
      }
      onClose={() => undefined}
      returnFocus={() => undefined}
    />
  )
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

describe('candidate list', () => {
  it('shows baseline, current and best apart, with verification and view-only reasons', async () => {
    show({
      candidates: [
        candidateView(1, { roles: ['baseline'] }),
        candidateView(2, { roles: ['current'] }),
        candidateView(3, {
          roles: ['best'],
          verification: { ref: 'check-9', status: 'passed', input: 'tree-1', at: 5 }
        }),
        candidateView(4, {
          recovery: { state: 'none', reasons: ['A plain folder has no pinned tree.'] }
        })
      ]
    })
    expect(await screen.findByText('Candidate 1')).toBeVisible()
    expect(screen.getByText('Baseline')).toBeVisible()
    expect(screen.getByText('Current')).toBeVisible()
    expect(screen.getByText('Best verified')).toBeVisible()
    expect(screen.getByText('Verified: check-9 (passed)')).toBeVisible()
    expect(screen.getByText(/A plain folder has no pinned tree/)).toBeVisible()
    expect(screen.getAllByRole('button', { name: 'Preview restore' })).toHaveLength(3)
  })

  it('records only when asked, naming the chat objective revision', async () => {
    show({
      answer: (method) =>
        method === 'agentSession.candidateCheckpointRecord'
          ? { ok: true, candidate: candidateView(2, { roles: ['current'] }) }
          : undefined
    })
    expect(await screen.findByText('Candidate 1')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Record candidate now' }))
    await waitFor(() => expect(screen.getByText(/Recorded as candidate 2/)).toBeVisible())
    expect(fakeHost.calls('agentSession.candidateCheckpointRecord')).toEqual([
      expect.objectContaining({ sessionId: 'session-1', objectiveRevision: 'pi-objective-v1' })
    ])
  })

  it('starts a new objective only after an explicit say-so, naming the current revision', async () => {
    let advanced = false
    show({
      capabilities: [
        AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
        AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_RUNTIME_CAPABILITY,
        AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_RUNTIME_CAPABILITY
      ],
      answer: (method, params) => {
        if (method === 'agentSession.candidateCheckpointObjective') {
          return advanced
            ? {
                current: { revision: 'host-obj-1', label: null, seq: 1, at: 1 },
                objectives: [
                  { revision: 'pi-objective-v1', label: null, seq: 0, at: null },
                  { revision: 'host-obj-1', label: null, seq: 1, at: 1 }
                ]
              }
            : {
                current: { revision: 'pi-objective-v1', label: null, seq: 0, at: null },
                objectives: [{ revision: 'pi-objective-v1', label: null, seq: 0, at: null }]
              }
        }
        if (method === 'agentSession.candidateCheckpointObjectiveSet') {
          advanced = true
          return {
            ok: true,
            objective: { revision: 'host-obj-1', label: null, seq: 1, at: 1 }
          }
        }
        if (method === 'agentSession.candidateCheckpoints') {
          return listOf(
            params.objectiveRevision === 'host-obj-1'
              ? []
              : [candidateView(1, { roles: ['baseline'] })]
          )
        }
        return undefined
      }
    })
    expect(await screen.findByText('Objective: Initial objective (current)')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Start a new objective' }))
    expect(await screen.findByText(/starts empty/)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Start new objective' }))
    await waitFor(() => expect(screen.getByText(/New objective started/)).toBeVisible())
    expect(fakeHost.calls('agentSession.candidateCheckpointObjectiveSet')).toEqual([
      expect.objectContaining({ sessionId: 'session-1', expectedCurrent: 'pi-objective-v1' })
    ])
    expect(screen.queryByText('Candidate 1')).toBeNull()
  })

  it('starts a new objective with the owner-entered allowed paths, shown on the objective', async () => {
    let advanced = false
    show({
      capabilities: [
        AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
        AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_RUNTIME_CAPABILITY
      ],
      answer: (method, params) => {
        if (method === 'agentSession.candidateCheckpointObjective') {
          return advanced
            ? {
                current: {
                  revision: 'host-obj-1',
                  label: null,
                  seq: 1,
                  at: 1,
                  allowedPaths: params?.allowedPaths ?? ['src', 'docs']
                },
                objectives: [
                  { revision: 'pi-objective-v1', label: null, seq: 0, at: null },
                  {
                    revision: 'host-obj-1',
                    label: null,
                    seq: 1,
                    at: 1,
                    allowedPaths: ['src', 'docs']
                  }
                ]
              }
            : {
                current: { revision: 'pi-objective-v1', label: null, seq: 0, at: null },
                objectives: [{ revision: 'pi-objective-v1', label: null, seq: 0, at: null }]
              }
        }
        if (method === 'agentSession.candidateCheckpointObjectiveSet') {
          advanced = true
          return {
            ok: true,
            objective: {
              revision: 'host-obj-1',
              label: null,
              seq: 1,
              at: 1,
              allowedPaths: params.allowedPaths
            }
          }
        }
        if (method === 'agentSession.candidateCheckpoints') {
          return listOf(
            params.objectiveRevision === 'host-obj-1'
              ? []
              : [candidateView(1, { roles: ['baseline'] })]
          )
        }
        return undefined
      }
    })
    expect(await screen.findByText('Objective: Initial objective (current)')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Start a new objective' }))
    expect(await screen.findByText(/starts empty/)).toBeVisible()
    fireEvent.change(screen.getByPlaceholderText(/Allowed paths/), {
      target: { value: 'src,docs/' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start new objective' }))
    await waitFor(() => expect(screen.getByText(/New objective started/)).toBeVisible())
    expect(fakeHost.calls('agentSession.candidateCheckpointObjectiveSet')).toEqual([
      expect.objectContaining({
        sessionId: 'session-1',
        expectedCurrent: 'pi-objective-v1',
        allowedPaths: ['src', 'docs']
      })
    ])
    expect(await screen.findByText(/Allowed paths: src, docs/)).toBeVisible()
  })

  it('names the allowed-paths field by its filter label and shows the non-enforcement note', async () => {
    show({
      capabilities: [AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_RUNTIME_CAPABILITY],
      answer: (method) => {
        if (method === 'agentSession.candidateCheckpointObjective') {
          return {
            current: { revision: 'pi-objective-v1', label: null, seq: 0, at: null },
            objectives: [{ revision: 'pi-objective-v1', label: null, seq: 0, at: null }]
          }
        }
        if (method === 'agentSession.candidateCheckpoints') {
          return listOf([])
        }
        return undefined
      }
    })
    expect(await screen.findByText('Objective: Initial objective (current)')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Start a new objective' }))
    expect(await screen.findByText(/starts empty/)).toBeVisible()
    expect(screen.getByLabelText(/Allowed paths for progress observation/)).toBeVisible()
    expect(screen.getByText(/does not restrict what the agent can edit/)).toBeVisible()
  })

  it('refuses an escaping allowed path in the dialog and preserves the entered text on a host refusal', async () => {
    show({
      capabilities: [AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_RUNTIME_CAPABILITY],
      answer: (method) => {
        if (method === 'agentSession.candidateCheckpointObjective') {
          return {
            current: { revision: 'pi-objective-v1', label: null, seq: 0, at: null },
            objectives: [{ revision: 'pi-objective-v1', label: null, seq: 0, at: null }]
          }
        }
        if (method === 'agentSession.candidateCheckpointObjectiveSet') {
          return { ok: false, reason: 'busy' }
        }
        if (method === 'agentSession.candidateCheckpoints') {
          return listOf([])
        }
        return undefined
      }
    })
    expect(await screen.findByText('Objective: Initial objective (current)')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Start a new objective' }))
    expect(await screen.findByText(/starts empty/)).toBeVisible()
    const field = screen.getByLabelText(/Allowed paths for progress observation/)
    fireEvent.change(field, { target: { value: '../escape' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start new objective' }))
    expect(await screen.findByText(/workspace-relative paths/)).toBeVisible()
    expect(fakeHost.calls('agentSession.candidateCheckpointObjectiveSet')).toEqual([])
    fireEvent.change(field, { target: { value: 'src' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start new objective' }))
    await waitFor(() => expect(screen.getByText(/still working/)).toBeVisible())
    // reopening the confirm after the refusal preserves what was entered
    fireEvent.click(screen.getByRole('button', { name: 'Start a new objective' }))
    expect(await screen.findByText(/starts empty/)).toBeVisible()
    expect(screen.getByLabelText(/Allowed paths for progress observation/)).toHaveValue('src')
    // cancelling the confirm is what clears the entered text
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Start a new objective' }))
    expect(await screen.findByText(/starts empty/)).toBeVisible()
    expect(screen.getByLabelText(/Allowed paths for progress observation/)).toHaveValue('')
  })

  it('shows unavailable, not the legacy list, when a capable host cannot answer the objective', async () => {
    show({
      capabilities: [
        AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
        AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_RUNTIME_CAPABILITY
      ],
      answer: (method) =>
        method === 'agentSession.candidateCheckpointObjective' ? undefined : undefined
    })
    expect(await screen.findByText("Couldn't load candidates.")).toBeVisible()
    expect(
      fakeHost
        .calls('agentSession.candidateCheckpoints')
        .every((params) => !('objectiveRevision' in params))
    ).toBe(true)
  })
})

describe('preview and restore', () => {
  it('picks ready files first, gates unowned files behind the say-so, and confirms explicitly', async () => {
    show({
      candidates: [candidateView(2, { roles: ['current'] })],
      answer: (method) => {
        if (method === 'agentSession.candidateCheckpointPreview') {
          return PREVIEW
        }
        if (method === 'agentSession.candidateCheckpointRestore') {
          return {
            ok: true,
            files: [
              { path: 'a.txt', state: 'restored' },
              { path: 'b.txt', state: 'restored' }
            ]
          }
        }
        return undefined
      }
    })
    expect(await screen.findByText('Candidate 2')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Preview restore' }))
    expect(await screen.findByText(/would lose their current contents/)).toBeVisible()
    expect(screen.getByText(/-old/)).toBeVisible()
    const confirm = screen.getByRole('button', { name: 'Restore picked files' })
    // Picking an unowned file is not enough: the say-so must be switched on too.
    fireEvent.click(screen.getByLabelText('b.txt'))
    expect(confirm).toBeDisabled()
    fireEvent.click(screen.getByLabelText(/Also restore files Quirky cannot prove Pi changed/))
    expect(confirm).not.toBeDisabled()
    fireEvent.click(confirm)
    await waitFor(() => expect(screen.getByText(/Restored 2 files/)).toBeVisible())
    const calls = fakeHost.calls('agentSession.candidateCheckpointRestore')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      objectiveRevision: 'pi-objective-v1',
      candidate: 2,
      previewId: 'preview-1',
      paths: ['a.txt', 'b.txt'],
      includeNotOwned: true,
      envelope: { sessionId: 'session-1' }
    })
  })

  it('shows the host refusal when the files changed since the preview', async () => {
    show({
      candidates: [candidateView(2)],
      answer: (method) => {
        if (method === 'agentSession.candidateCheckpointPreview') {
          return PREVIEW
        }
        if (method === 'agentSession.candidateCheckpointRestore') {
          return { ok: false, reason: 'changed' }
        }
        return undefined
      }
    })
    expect(await screen.findByText('Candidate 2')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Preview restore' }))
    expect(await screen.findByText(/would lose their current contents/)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Restore picked files' }))
    await waitFor(() => expect(screen.getByText(/changed since the preview/)).toBeVisible())
  })
})

describe('disposable copies', () => {
  it('retains a dirty copy until the person removes their files, then settles on retry', async () => {
    let cleanups = 0
    show({
      exports: [EXPORT_VIEW],
      answer: (method) => {
        if (method === 'agentSession.candidateCheckpointExportCleanup') {
          cleanups++
          return cleanups === 1 ? { ok: false, reason: 'changed' } : { ok: true }
        }
        return undefined
      }
    })
    expect(await screen.findByText(/quirky-pi-candidate-export-x/)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Clean up copy' }))
    expect(await screen.findByText(/so it stays/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Remove it anyway' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Clean up copy' }))
    await waitFor(() => expect(screen.getByText(/That copy is gone/)).toBeVisible())
    expect(cleanups).toBe(2)
    const calls = fakeHost.calls('agentSession.candidateCheckpointExportCleanup')
    expect(calls[0]).toEqual({ sessionId: 'session-1', exportId: 'export-1' })
    expect(calls[1]).toEqual({ sessionId: 'session-1', exportId: 'export-1' })
  })
})
