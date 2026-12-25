import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import {
  LoopAgentChanger,
  type LoopAgentChangeControl,
  type LoopAgentChangePorts,
  type LoopAgentChangeRequest
} from './loop-agent-change'
import { LoopAgentChangeStore } from './loop-agent-change-store'
import { launchLoopAgent } from './loop-agent-launch'
import { sessionBindingOf, type LoopSessionPane } from './loop-agent-sessions'
import { LoopBudgetLedger } from './loop-budget-ledger'
import { LoopBudgetStore } from './loop-budget-store'
import { adaptiveLoop } from './loop-budget.test-support'
import { LoopDatabase, type LoopInsert, type StoredLoop } from './loop-database'
import type { Harness } from './loop-driver.test-support'
import { LoopStore } from './loop-store'
import { FRESH_SESSION_HANDOFF, type LoopWorkerHandoffPort } from './loop-worker-handoff'

export type PortName = 'launch' | 'ready' | 'stop' | 'close'
type Terminal = LoopSessionPane & {
  agent: string
  state: 'live' | 'exited' | 'lost'
  /** Its tab is pinned, or its process ignores the close. */
  refusesClose?: boolean
  isInUse?: boolean
}

export const TO_SECOND: LoopAgentChangeRequest = {
  step: 'rotate',
  to: {
    member: 'second',
    binding: { agent: 'codex', model: 'gpt-5.5-codex', permissionMode: 'ask' },
    permission: 'ask'
  },
  trigger: { kind: 'stalled', attempts: [{ n: 3, attempt: 0 }], signals: ['stagnation'] },
  skipped: []
}
export const RESET: LoopAgentChangeRequest = {
  ...TO_SECOND,
  step: 'reset',
  to: { member: 'main', binding: null, permission: null }
}

const directories: string[] = []
const databases: LoopDatabase[] = []

/** Another session takes over the loop of a driver harness, as a finished change leaves it. */
export async function replaceAgent(
  h: Harness,
  { to, ...request }: LoopAgentChangeRequest = TO_SECOND,
  afterN = 1
): Promise<void> {
  const agents = new LoopAgentChangeStore(h.database)
  const pane = await launchLoopAgent(h.runtime, h.row())
  const change = agents.begin(
    'loop-1',
    {
      ...request,
      toMember: to.member,
      scope: 'loop',
      claim: null,
      objectiveRevision: 1,
      configRevision: 1,
      restoreEpoch: 0,
      afterN
    },
    sessionBindingOf(
      h.row(),
      to.member,
      to.binding && { binding: to.binding, permission: to.permission }
    )
  )
  agents.launched('loop-1', change, pane)
  agents.releasing('loop-1', change)
  agents.done('loop-1', change, 'exited')
  const { tabId, paneKey, ptyId } = pane
  h.store.updateLoop('loop-1', { tabId, paneKey, ptyId })
}

export function removeChangeWorlds(): void {
  databases.splice(0).forEach((database) => database.close())
  directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true }))
}

/**
 * Terminals that outlive Quirky, and a loop on disk. `restart` drops everything the process knew.
 * `dieAt` ends the process inside a call to a terminal, before or after the call took effect.
 */
export function createChangeWorld(
  options: {
    config?: Partial<LoopConfig>
    loop?: Partial<LoopInsert>
    handoff?: LoopWorkerHandoffPort
  } = {}
) {
  const directory = mkdtempSync(join(tmpdir(), 'loop-agent-change-'))
  directories.push(directory)
  const terminals: Terminal[] = [
    { tabId: 'tab-0', paneKey: 'tab-0:a', ptyId: 'pty-0', agent: 'claude', state: 'live' }
  ]
  const launchedWith: Pick<StoredLoop, 'agent' | 'launchOverrides'>[] = []
  const during: Partial<Record<PortName, () => void>> = {}
  let death: { at: PortName; when: 'before' | 'after'; died: () => void } | null = null
  let abort = new AbortController()
  let isClosing = false

  const terminal = ({ ptyId }: LoopSessionPane): Terminal | undefined =>
    terminals.find((candidate) => candidate.ptyId === ptyId)

  async function call<T>(name: PortName, effect: () => T): Promise<T> {
    const dies = death?.at === name ? death : null
    const die = (): Promise<never> => {
      dies?.died()
      return new Promise(() => undefined)
    }
    if (dies?.when === 'before') {
      return die()
    }
    during[name]?.()
    const result = effect()
    return dies ? die() : result
  }

  function close(pane: LoopSessionPane): Terminal['state'] {
    const found = terminal(pane)
    if (found?.state === 'live' && !found.refusesClose) {
      found.state = 'exited'
    }
    return found?.state ?? 'lost'
  }

  const ports: LoopAgentChangePorts = {
    launch: ({ agent, launchOverrides }) =>
      call('launch', () => {
        launchedWith.push({ agent, launchOverrides })
        const id = terminals.length
        const pane = { tabId: `tab-${id}`, paneKey: `tab-${id}:a`, ptyId: `pty-${id}` }
        terminals.push({ ...pane, agent, state: 'live' })
        return pane
      }),
    awaitReady: (_loop, pane, signal) =>
      call('ready', () =>
        signal.aborted ? 'aborted' : terminal(pane)?.state === 'live' ? 'ready' : 'crashed'
      ),
    isInUse: (pane) => terminal(pane)?.isInUse ?? false,
    isLive: (pane) => terminal(pane)?.state === 'live',
    stop: (pane) =>
      call('stop', () => {
        const state = close(pane)
        return state === 'exited' ? 'gone' : state === 'live' ? 'running' : 'unknown'
      }),
    closeUnused: (pane) => call('close', () => !terminal(pane)?.isInUse && close(pane) === 'exited')
  }

  function open() {
    const database = new LoopDatabase(directory)
    databases.push(database)
    let clock = 1000
    const now = (): number => (clock += 1)
    const loops = new LoopStore(database, now)
    const agents = new LoopAgentChangeStore(database, now)
    const ledger = new LoopBudgetLedger(database, new LoopBudgetStore(database, now), now)
    const changer = new LoopAgentChanger({
      loops,
      agents,
      ledger,
      handoff: options.handoff ?? FRESH_SESSION_HANDOFF,
      openFindings: () => [],
      ports
    })
    return { database, loops, agents, ledger, changer }
  }

  let host = open()
  host.loops.insertLoop({
    id: 'loop-1',
    worktreeId: 'wt-1',
    workspaceKind: 'git',
    executionHostId: 'local',
    name: 'Fix tests',
    slug: 'fix-tests-1',
    agent: 'claude',
    preset: 'until-done',
    config: {
      promptSource: { kind: 'repeat', body: 'fix the failing tests' },
      pacing: { kind: 'on-idle' },
      sessionPolicy: 'continue',
      done: {},
      caps: {},
      noProgress: true,
      checkpointCommits: false,
      askBeforeNext: false,
      resumeAtLimitReset: false,
      ...adaptiveLoop({ agents: TWO_AGENTS, ...options.config })
    },
    state: 'running',
    tabId: 'tab-0',
    paneKey: 'tab-0:a',
    ptyId: 'pty-0',
    ...options.loop
  })

  const control = (): LoopAgentChangeControl => ({
    signal: abort.signal,
    isClosing: () => isClosing
  })
  const row = (): StoredLoop => {
    const loop = host.loops.getLoop('loop-1')
    if (!loop) {
      throw new Error('loop missing')
    }
    return loop
  }

  return {
    terminals,
    launchedWith,
    during,
    row,
    get host() {
      return host
    },
    change: (request: LoopAgentChangeRequest = TO_SECOND) =>
      host.changer.change('loop-1', request, control()),
    settle: () => host.changer.settle('loop-1', control()),
    abandon: () => host.changer.abandon('loop-1', control()),
    pauseNow: () => abort.abort(),
    closeQuirky: () => {
      isClosing = true
      abort.abort()
    },
    restart: () => {
      host.database.close()
      databases.splice(databases.indexOf(host.database), 1)
      death = null
      isClosing = false
      abort = new AbortController()
      host = open()
    },
    /** Resolves when the process has died there. */
    dieAt: (at: PortName, when: 'before' | 'after') =>
      new Promise<void>((resolve) => {
        death = { at, when, died: resolve }
      }),
    sessions: () =>
      host.agents
        .sessions('loop-1')
        .map(({ seq, member, state, detail }) =>
          [seq, member, state, detail].filter((part) => part !== null).join(' ')
        ),
    changes: () =>
      host.agents
        .changes('loop-1')
        .map(({ step, state, detail }) =>
          [step, state, detail].filter((part) => part !== null).join(' ')
        ),
    live: () => terminals.filter(({ state }) => state === 'live').map(({ ptyId }) => ptyId),
    resets: () =>
      Object.keys(host.ledger.read(row()).state.operations).filter((id) => id.endsWith(':reset'))
        .length
  }
}
export type ChangeWorld = ReturnType<typeof createChangeWorld>
