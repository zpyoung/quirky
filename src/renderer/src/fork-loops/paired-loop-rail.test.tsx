// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalPaneController } from '@/components/terminal-pane/use-terminal-pane-controller'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import { useAppStore } from '@/store'
import {
  completeObjective,
  makeAdaptiveLoop
} from '../../../shared/fork-loops/adaptive-loop.test-fixture'
import type { LoopAgentsReport } from '../../../shared/fork-loops/loop-agent-report'
import type { LoopFinding } from '../../../shared/fork-loops/loop-finding'
import type { LoopSnapshot } from '../../../shared/fork-loops/loop-types'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { loopHostApi } from './loop-host-api'
import { LoopRail } from './LoopRail'
import {
  LEAF_ID,
  makePairedLoop,
  MIRRORED_TAB_ID,
  setFolderOwners,
  setPairedContact
} from './paired-loop-host.test-fixture'
import { PAIRED_LOOPS_INTERVAL_MS } from './paired-loops-poller'
import { pairedLoopsStore, readPairedLoops, recordPairedLoopList } from './paired-loops-store'
import { useTerminalPaneLoopRail } from './use-terminal-pane-loop-rail'

type Send = (method: string, params: unknown) => unknown

const hosts = vi.hoisted(() => ({ send: new Map<string, Send>() }))

vi.mock('@/runtime/runtime-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callRuntimeRpc: async (target: RuntimeClientTarget, method: string, params: unknown) => {
    if (target.kind !== 'environment') {
      throw new Error('a paired loop reached this app')
    }
    return hosts.send.get(target.environmentId)?.(method, params)
  }
}))

const initialState = useAppStore.getInitialState()
let previousApi: unknown

/** A paired host holding one loop; records every request that is not a read. */
function installHost(environmentId: string, initial: LoopSnapshot = makePairedLoop()) {
  const host = {
    loop: initial,
    actions: [] as [string, unknown][],
    fail: null as Error | null,
    failGet: null as Error | null
  }
  hosts.send.set(environmentId, (method, params) => {
    if (method === 'loops:list') {
      return [host.loop]
    }
    if (method === 'loops:get') {
      if (host.failGet) {
        throw host.failGet
      }
      return host.loop
    }
    host.actions.push([method, params])
    if (host.fail) {
      throw host.fail
    }
    host.loop = { ...host.loop, state: method === 'loops:pause' ? 'paused' : host.loop.state }
    return host.loop
  })
  return host
}

function PairedTab({ worktreeId }: { worktreeId: string }): React.ReactNode {
  const containerRef = useRef<HTMLDivElement>(null)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these controller fields.
  const controller = {
    containerRef,
    managedPanes: [{ leafId: LEAF_ID }],
    tabId: MIRRORED_TAB_ID,
    terminalContentVisible: true,
    worktreeId
  } as unknown as TerminalPaneController
  const rail = useTerminalPaneLoopRail(controller)
  return (
    <div>
      <div ref={containerRef} />
      {rail}
    </div>
  )
}

const settle = (ms = 0): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

async function renderPairedTab(worktreeId = 'folder:f1'): Promise<void> {
  render(<PairedTab worktreeId={worktreeId} />)
  await settle()
}

const button = (name: string): HTMLElement => screen.getByRole('button', { name })

beforeEach(() => {
  vi.useFakeTimers()
  previousApi = window.api
  Object.defineProperty(window, 'api', { configurable: true, value: {} })
  useAppStore.setState(initialState, true)
  setPairedContact('env-a', 'live')
  setPairedContact('env-b', 'live')
  setFolderOwners('runtime:env-a')
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  hosts.send.clear()
  pairedLoopsStore.setState({ reads: new Map() })
  useAppStore.setState(initialState, true)
  Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
})

describe('loop rail on a paired tab', () => {
  it('shows and pauses the loop on the host that owns the folder workspace', async () => {
    const hostA = installHost('env-a')
    const elsewhere = makePairedLoop({ name: 'Same id elsewhere' })
    const hostB = installHost('env-b', elsewhere)
    recordPairedLoopList('env-b', [elsewhere])
    await renderPairedTab()

    expect(screen.getByRole('heading', { name: 'Fix the flaky tests' })).toBeInTheDocument()
    fireEvent.click(button('Pause'))
    await settle()

    expect(button('Resume')).toBeEnabled()
    expect(hostA.actions).toEqual([['loops:pause', { loopId: 'loop-1', mode: 'after-iteration' }]])
    expect(hostB.actions).toEqual([])
    expect(useAppStore.getState().loopsById).toEqual({})
    expect(readPairedLoops('env-b')?.loops).toEqual([elsewhere])
  })

  it('shows and pauses a loop whose newer host says more than this version knows', async () => {
    const known = makeAdaptiveLoop(completeObjective, null, {
      state: 'paused',
      pauseReason: 'ask-before-next',
      pauseDetail: 'no-eligible-agent',
      tab: makePairedLoop().tab
    })
    const loop = Object.assign(known, {
      race: { id: 'race-1', revision: 9, state: 'from-a-newer-host', workers: {} },
      fromANewerHost: { anything: true }
    })
    const host = installHost('env-a', loop)
    await renderPairedTab()

    expect(
      screen.getByText('None of the other agents can take over. Open Agents to see why.')
    ).toBeInTheDocument()
    fireEvent.click(button('Resume'))
    await settle()
    expect(host.actions).toEqual([['loops:resume', { loopId: 'loop-1' }]])
  })

  it('says why a loop paused when only its newer host knows the reason', async () => {
    const known = makeAdaptiveLoop(completeObjective, null, {
      state: 'paused',
      tab: makePairedLoop().tab
    })
    installHost('env-a', Object.assign(known, { pauseReason: 'moon-phase' }))
    await renderPairedTab()

    expect(screen.getByText('Moon phase')).toBeInTheDocument()
  })

  it('reads and dismisses a finding of the critic on the host that owns the loop', async () => {
    const summary = {
      level: 'keep-going',
      builder: { member: 'main', agent: 'claude', model: null, isMain: true, sinceIteration: 1 },
      changesUsed: 0,
      maxChanges: 4,
      changing: null,
      next: null,
      lastChange: null,
      openFindings: 1
    } as const
    const finding: LoopFinding = {
      id: 'finding-1',
      scope: 'loop',
      objectiveRevision: 1,
      raised: { review: 1, subject: 'digest', n: 4, attempt: 0, builderSession: 1 },
      claim: 'The parser drops trailing commas.',
      requirement: '',
      artifact: 'work',
      quote: 'tokens.push(comma)',
      state: 'open',
      closed: null
    }
    const report: LoopAgentsReport = {
      plan: { version: 1, exploration: 'keep-going', pool: [], maxChanges: 4 },
      summary,
      members: [],
      sessions: [],
      changes: [],
      reviews: [],
      findings: [finding]
    }
    const { tab } = makePairedLoop()
    const loop = makeAdaptiveLoop(completeObjective, null, { tab, agents: summary })
    setPairedContact('env-a', 'live', ['loops.v1', 'loops.adaptive.v1', 'loops.agents.v1'])
    const sent: [string, unknown][] = []
    hosts.send.set('env-a', (method, params) => {
      if (method === 'loops:list') {
        return [loop]
      }
      sent.push([method, params])
      return method === 'loops:get' ? loop : report
    })
    await renderPairedTab()
    fireEvent.click(button('Changes and findings'))
    await settle()
    fireEvent.click(button('Dismiss'))
    fireEvent.change(screen.getByLabelText('Why this should not hold the work back'), {
      target: { value: 'Out of scope' }
    })
    fireEvent.click(button('Dismiss finding'))
    await settle()

    expect(sent.filter(([method]) => method === 'loops:dismissFinding')).toEqual([
      ['loops:dismissFinding', { loopId: 'loop-1', findingId: 'finding-1', reason: 'Out of scope' }]
    ])
  })

  it('works for a git worktree owned by the paired host', async () => {
    const worktreeId = 'repo-1::/srv/w'
    useAppStore.setState({
      restoredRuntimeHostIdByWorkspaceSessionKey: { [worktreeId]: 'runtime:env-a' },
      activeWorktreeId: worktreeId,
      activeWorkspaceExecutionHostId: 'runtime:env-a'
    })
    const host = installHost('env-a', makePairedLoop({ worktreeId }))
    await renderPairedTab(worktreeId)
    fireEvent.click(button('Pause'))
    await settle()

    expect(host.actions).toHaveLength(1)
  })

  it('keeps the last display out of date without contact and replays nothing after it', async () => {
    const host = installHost('env-a')
    await renderPairedTab()
    act(() => setPairedContact('env-a', 'lost'))

    expect(screen.getByText(/This may be out of date/)).toBeInTheDocument()
    expect(
      screen.getByText("Quirky can't reach this host. Actions return when it reconnects.")
    ).toBeInTheDocument()
    for (const name of ['Pause', 'Steer…', 'Edit', 'Stop']) {
      expect(button(name)).toBeDisabled()
    }
    fireEvent.click(button('Pause'))
    await settle(PAIRED_LOOPS_INTERVAL_MS * 3)

    host.loop = makePairedLoop({ state: 'paused', pauseReason: 'interrupted-by-restart' })
    act(() => setPairedContact('env-a', 'live'))
    expect(button('Pause')).toBeDisabled()
    await settle()

    expect(button('Resume')).toBeEnabled()
    expect(screen.queryByText(/This may be out of date/)).not.toBeInTheDocument()
    expect(host.actions).toEqual([])
  })

  it('saves settings over what the host has now, not over the last poll', async () => {
    const host = installHost('env-a')
    await renderPairedTab()
    fireEvent.click(button('Edit'))
    fireEvent.change(screen.getByLabelText('Maximum iterations'), { target: { value: '8' } })
    host.loop = makePairedLoop({
      config: { ...host.loop.config, caps: { maxIterations: 10, maxActiveMinutes: 30 } }
    })
    fireEvent.click(button('Save'))
    await settle()

    expect(host.actions).toEqual([
      [
        'loops:edit',
        { loopId: 'loop-1', patch: { caps: { maxIterations: 8, maxActiveMinutes: 30 } } }
      ]
    ])
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
  })

  it('asks before replacing a setting changed elsewhere since the last poll', async () => {
    const host = installHost('env-a')
    await renderPairedTab()
    fireEvent.click(button('Edit'))
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'ship it' } })
    host.loop = makePairedLoop({
      config: { ...host.loop.config, promptSource: { kind: 'repeat', body: 'write docs' } }
    })
    fireEvent.click(button('Save'))
    await settle()

    expect(screen.getByRole('alert')).toHaveTextContent('was just changed elsewhere')
    expect(screen.getByLabelText('Prompt')).toHaveValue('ship it')
    expect(host.actions).toEqual([])
  })

  it('saves nothing and keeps the draft when the current settings cannot be read', async () => {
    const host = installHost('env-a')
    await renderPairedTab()
    fireEvent.click(button('Edit'))
    fireEvent.change(screen.getByLabelText('Maximum iterations'), { target: { value: '8' } })
    host.failGet = new Error('Loop loop-1 not found')
    fireEvent.click(button('Save'))
    await settle()

    expect(screen.getByRole('alert')).toHaveTextContent('Loop loop-1 not found')
    expect(screen.getByLabelText('Maximum iterations')).toHaveValue('8')
    expect(host.actions).toEqual([])
  })

  it('says an action is not sent again when contact drops before the answer', async () => {
    const host = installHost('env-a')
    await renderPairedTab()
    host.fail = Object.assign(new Error('socket closed'), { code: 'remote_runtime_unavailable' })
    fireEvent.click(button('Pause'))
    await settle(PAIRED_LOOPS_INTERVAL_MS)

    expect(screen.getByRole('alert')).toHaveTextContent(
      "Quirky lost contact before the host answered. It won't send this again."
    )
    expect(host.actions).toHaveLength(1)
  })

  it('explains an action the host is too old to run', async () => {
    const host = installHost('env-a')
    await renderPairedTab()
    host.fail = new RuntimeRpcCallError({
      id: '1',
      ok: false,
      error: { code: 'method_not_found', message: 'Unknown method: loops:pause' },
      _meta: { runtimeId: 'runtime-1' }
    })
    fireEvent.click(button('Pause'))
    await settle()
    expect(screen.getByRole('alert')).toHaveTextContent('Update Quirky on the host.')

    act(() => setPairedContact('env-a', 'older-host'))
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('Update Quirky on the host.')
    expect(button('Pause')).toBeDisabled()
  })

  it('refuses a setting the host is too old for, and keeps the edit until it can be sent', async () => {
    const loop = makePairedLoop()
    const config = { ...loop.config, handoff: { version: 1, policy: 'evidence-only' } } as const
    const host = installHost('env-a', { ...loop, config })
    await renderPairedTab()
    fireEvent.click(button('Edit'))
    fireEvent.click(button('Advanced'))
    fireEvent.change(screen.getByLabelText('Files to point new sessions to'), {
      target: { value: 'docs/plan.md' }
    })
    fireEvent.click(button('Save'))
    await settle()
    expect(screen.getByRole('alert')).toHaveTextContent('too old to choose what new iterations')
    expect(host.actions).toEqual([])

    act(() => setPairedContact('env-a', 'live', ['loops.v1', 'loops.handoff.v1']))
    await settle(PAIRED_LOOPS_INTERVAL_MS)
    fireEvent.click(button('Save'))
    await settle()
    const handoff = { ...config.handoff, artifacts: [{ path: 'docs/plan.md' }] }
    expect(host.actions).toEqual([['loops:edit', { loopId: 'loop-1', patch: { handoff } }]])

    const api = loopHostApi({ kind: 'environment', environmentId: 'env-a' })
    const referee = { version: 1, mode: 'advise' } as const
    await expect(api.edit('loop-1', { referee })).rejects.toThrow('too old to give progress advice')
    expect(host.actions).toHaveLength(1)
  })

  it('sends nothing when a second host claims the workspace', async () => {
    const host = installHost('env-a')
    await renderPairedTab()
    act(() => setFolderOwners('runtime:env-a', 'local'))

    expect(screen.getByText(/More than one host has this workspace/)).toBeInTheDocument()
    expect(screen.getByText(/This may be out of date/)).toBeInTheDocument()
    fireEvent.click(button('Pause'))
    await settle()
    expect(host.actions).toEqual([])
  })

  it('keeps a loop of this app visible, without actions, while a paired host owns its workspace', async () => {
    const tab = { tabId: 'local-tab', paneKey: `local-tab:${LEAF_ID}` }
    useAppStore.getState().applyLoopSnapshot(makePairedLoop({ tab }))
    render(<LoopRail paneKey={tab.paneKey} />)

    expect(screen.getByRole('heading', { name: 'Fix the flaky tests' })).toBeInTheDocument()
    expect(button('Pause')).toBeDisabled()
  })

  it('shows no loop once the host refuses this client', async () => {
    installHost('env-a')
    await renderPairedTab()
    act(() => setPairedContact('env-a', 'refused'))

    expect(screen.queryByRole('complementary', { name: 'Loop' })).not.toBeInTheDocument()
  })
})
