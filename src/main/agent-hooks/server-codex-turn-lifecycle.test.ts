import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer, _internals } from './server'
import { CODEX_CAPACITY_MESSAGE } from '../../shared/codex-capacity-notice'
import { PANE } from './server.test-fixtures'
import {
  disposeHookRig,
  hookPoster,
  inferenceBaseline,
  jsonl,
  paneRow,
  startHookServer,
  tempDir
} from './server-hook-rig.test-fixture'

vi.mock('../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../telemetry/cohort-classifier', () => ({
  getCohortAtEmit: () => ({ nth_repo_added: 2 })
}))

beforeEach(() => _internals.resetCachesForTests())

afterEach(() => {
  disposeHookRig()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

type Payload = Record<string, unknown>

const event = (payload: Payload): string => jsonl({ type: 'event_msg', payload })
const settle = (ms = 1_200) => new Promise((resolve) => setTimeout(resolve, ms))

async function codexPane(payloadDefaults: Payload = {}) {
  const server = await startHookServer()
  return { server, post: hookPoster(server, 'codex', payloadDefaults) }
}

const firstRow = (server: AgentHookServer) => server.getStatusSnapshot()[0]

describe('Codex Ctrl+C status inference', () => {
  it.each([null, 'ssh-connection'])('preserves working status on host %s', (connectionId) => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const server = new AgentHookServer()
    const relay = (hookEventName: string, state: 'working' | 'done') =>
      server.ingestRemote(
        {
          paneKey: PANE,
          tabId: 'tab-1',
          worktreeId: 'folder-1',
          hookEventName,
          payload: { state, prompt: 'main task', agentType: 'codex' }
        },
        connectionId
      )
    relay('UserPromptSubmit', 'working')
    const baseline = firstRow(server)
    const request = { ...inferenceBaseline(server), intent: 'ctrl-c' as const }
    vi.setSystemTime(1_500)
    expect(server.inferInterrupt(request)).toBe(false)
    expect(server.getStatusSnapshot()).toEqual([baseline])

    relay('Stop', 'done')
    expect(firstRow(server)).toMatchObject({ state: 'done' })
    expect(firstRow(server).interrupted).toBeUndefined()
  })
})

// Why: the order (and the late PostToolUse) is what codex-cli 0.159.3 posted live for Esc on an
// approval prompt, then Esc while `sleep 40` ran; the shell finished 24s after the Interrupt.
const TURN_1 = { session_id: 'session-1', turn_id: 'turn-1', model: 'gpt-5.5' }
const TURN_2 = { session_id: 'session-1', turn_id: 'turn-2', model: 'gpt-5.5' }
const BASH = { tool_name: 'Bash', tool_input: { command: 'sleep 40' }, tool_use_id: 'exec-2' }

describe("Codex's Interrupt hook through the status store", () => {
  it('settles a declined approval and a cancelled tool, and holds the late tool result', async () => {
    const { server, post } = await codexPane()
    await post({ ...TURN_1, hook_event_name: 'UserPromptSubmit', prompt: 'touch hello.txt' })
    await post({ ...TURN_1, ...BASH, hook_event_name: 'PreToolUse' })
    await post({ ...TURN_1, ...BASH, hook_event_name: 'PermissionRequest' })
    expect(paneRow(server)?.state).toBe('waiting')

    await post({ ...TURN_1, hook_event_name: 'Interrupt', permission_mode: 'default' })
    expect(paneRow(server)).toMatchObject({
      state: 'done',
      interrupted: true,
      mainAgent: { state: 'done', outcome: 'cancellation' }
    })

    await post({ ...TURN_2, hook_event_name: 'UserPromptSubmit', prompt: 'sleep 40' })
    await post({ ...TURN_2, ...BASH, hook_event_name: 'PreToolUse' })
    expect(paneRow(server)?.state).toBe('working')

    await post({ ...TURN_2, hook_event_name: 'Interrupt', permission_mode: 'default' })
    expect(paneRow(server)).toMatchObject({ state: 'done', interrupted: true })

    const lateBy = Date.now() + 24_000
    vi.spyOn(Date, 'now').mockReturnValue(lateBy)
    await post({ ...TURN_2, ...BASH, hook_event_name: 'PostToolUse', tool_response: '' })
    expect(paneRow(server)).toMatchObject({
      state: 'done',
      mainAgent: { state: 'done', outcome: 'cancellation' }
    })
  })
})

describe('skipping a Codex async question', () => {
  it('drops one question per skip and returns the row to working after the last', async () => {
    const { server, post } = await codexPane({ turn_id: 'turn-1' })
    const skip = (): boolean =>
      server.inferQuestionAnswered({ ...inferenceBaseline(server), codexSkip: true })
    await post({ hook_event_name: 'UserPromptSubmit', prompt: 'Set up a db' })
    await post({
      hook_event_name: 'PreToolUse',
      tool_name: 'request_user_input_async',
      tool_input: { questions: [{ title: 'Which database?' }, { title: 'Which table name?' }] },
      tool_use_id: 'call_1'
    })
    expect(paneRow(server)).toMatchObject({ state: 'waiting', agentType: 'codex' })

    expect(skip()).toBe(true)
    expect(paneRow(server)?.state).toBe('waiting')
    expect(skip()).toBe(true)
    const settled = paneRow(server)
    expect(settled?.state).toBe('working')
    expect(settled?.interactivePrompt).toBeUndefined()
    expect(skip()).toBe(false)
  })
})

describe('Codex capacity verdict in the shared status store', () => {
  it('keeps a local failure through Stop and child activity, then clears it on retry', async () => {
    const { server, post } = await codexPane({ session_id: 'session-1' })
    await post({ hook_event_name: 'UserPromptSubmit', prompt: 'Say hi', model: 'gpt-5' })
    const previous = paneRow(server)
    server.ingestTerminalStatus({
      paneKey: PANE,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      payload: {
        state: 'done',
        agentType: 'codex',
        prompt: previous?.prompt ?? '',
        model: previous?.model,
        lastAssistantMessage: CODEX_CAPACITY_MESSAGE,
        mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: Date.now() }
      }
    })
    expect(paneRow(server)).toMatchObject({
      prompt: 'Say hi',
      model: 'gpt-5',
      lastAssistantMessage: CODEX_CAPACITY_MESSAGE,
      providerSession: { id: 'session-1' },
      mainAgent: { state: 'done', outcome: 'failure' }
    })
    await post({ hook_event_name: 'Stop' })
    await post({ hook_event_name: 'SubagentStart', agent_id: 'child-1' })
    expect(paneRow(server)).toMatchObject({
      state: 'working',
      mainAgent: { state: 'done', outcome: 'failure' }
    })
    await post({ hook_event_name: 'UserPromptSubmit', prompt: 'Say hi' })
    expect(paneRow(server)?.mainAgent).toMatchObject({ state: 'working' })
    expect(paneRow(server)?.mainAgent?.outcome).toBeUndefined()
  })

  it('accepts host capacity evidence after an earlier done and preserves it across relay restatements', () => {
    const server = new AgentHookServer()
    const done = { state: 'done' as const, agentType: 'codex', prompt: 'Say hi' }
    server.ingestRemote(
      {
        paneKey: PANE,
        payload: { ...done, mainAgent: { state: 'done', stateStartedAt: 1 } }
      },
      'ssh-host'
    )
    server.ingestTerminalStatus({
      paneKey: PANE,
      connectionId: 'ssh-host',
      payload: { ...done, mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: 2 } }
    })
    server.ingestRemote({ paneKey: PANE, hookEventName: 'Stop', payload: done }, 'ssh-host')
    expect(paneRow(server)?.mainAgent?.outcome).toBe('failure')
  })
})

// Captured from a completed Codex CLI 0.159.0 /review; session and turn IDs were replaced.
const reviewRecords = readFileSync(
  new URL('./__fixtures__/codex-review-child-0159.jsonl', import.meta.url),
  'utf8'
)
  .trimEnd()
  .split('\n')

describe('Codex turn completion without Stop', () => {
  async function host() {
    const directory = tempDir('codex-turn-end-')
    const { server, post } = await codexPane({ session_id: 'root-session' })
    const published: (string | undefined)[] = []
    server.setListener((status) => published.push(status.hookEventName))
    return { directory, desktop: server, hook: post, published }
  }

  it('settles a /review from its child rollout and leaves later turns working', async () => {
    const { directory, desktop, hook, published } = await host()
    const childPath = join(directory, 'review-child.jsonl')
    writeFileSync(childPath, `${reviewRecords[0]}\n`)
    // Real review hooks carry the root session ID and child turn/path, with no agent_id or Stop.
    const review = { transcript_path: childPath, turn_id: 'child-turn' }
    await hook({ ...review, hook_event_name: 'UserPromptSubmit', prompt: 'Review changes' })
    for (const hookEventName of ['PreToolUse', 'PostToolUse', 'PreToolUse', 'PostToolUse']) {
      await hook({ ...review, hook_event_name: hookEventName, tool_name: 'Bash' })
    }
    expect(firstRow(desktop)).toMatchObject({
      state: 'working',
      providerSession: { id: 'root-session', transcriptPath: childPath }
    })

    appendFileSync(childPath, `${reviewRecords[1]}\n`)
    await vi.waitFor(
      () =>
        expect(firstRow(desktop)).toMatchObject({ state: 'done', mainAgent: { state: 'done' } }),
      { timeout: 3_000 }
    )
    // Desktops that predate host-owned turn verdicts still recognize a labelled Stop.
    expect(published.at(-1)).toBe('Stop')

    // Neither a compaction queued before the next prompt nor a newer turn replays the review's end.
    await hook({ hook_event_name: 'SessionStart', source: 'compact', transcript_path: childPath })
    await settle()
    expect(published.at(-1)).toBe('SessionStart')
    appendFileSync(childPath, event({ type: 'task_started', turn_id: 'next-turn' }))
    await hook({
      ...review,
      turn_id: 'next-turn',
      hook_event_name: 'UserPromptSubmit',
      prompt: 'Next'
    })
    await settle()
    expect(firstRow(desktop)).toMatchObject({ mainAgent: { state: 'working' } })
    // A delayed hook from the review's ended turn does not end the newer turn.
    await hook({ ...review, hook_event_name: 'PostToolUse', tool_name: 'Bash' })
    expect(firstRow(desktop)).toMatchObject({ mainAgent: { state: 'working' } })

    // A real Stop that lands before its rollout end, then a compaction, never rearms that turn.
    await hook({ ...review, turn_id: 'next-turn', hook_event_name: 'Stop' })
    await hook({ hook_event_name: 'SessionStart', source: 'compact', transcript_path: childPath })
    appendFileSync(childPath, event({ type: 'task_complete', turn_id: 'next-turn' }))
    await settle()
    expect(published.slice(-2)).toEqual(['Stop', 'SessionStart'])
  })

  it.each([
    ['locally', 'in an earlier poll', true],
    ['locally', 'in the same poll', false]
  ])('settles a failed turn %s after a child finished %s', async (_, __, separatePolls) => {
    const { directory, desktop, hook, published } = await host()
    const day = join(directory, '2026', '10', '16')
    mkdirSync(day, { recursive: true })
    const rootPath = join(day, 'rollout-2026-10-16T00-00-00-root.jsonl')
    const childId = '0199aaaa-bbbb-cccc-dddd-eeeeffff0001'
    const childPath = join(day, `rollout-2026-10-16T00-00-01-${childId}.jsonl`)
    const root = { transcript_path: rootPath, turn_id: 'root-turn' }
    writeFileSync(rootPath, event({ type: 'task_started', turn_id: 'root-turn' }))
    await hook({ ...root, hook_event_name: 'UserPromptSubmit', prompt: 'Do the task' })
    const started = { agent_thread_id: childId, kind: 'started', occurred_at_ms: Date.now() }
    appendFileSync(rootPath, event({ type: 'sub_agent_activity', ...started }))
    writeFileSync(childPath, event({ type: 'task_started', turn_id: 'child-turn' }))
    await hook({ ...root, hook_event_name: 'PostToolUse', tool_name: 'spawn_agent' })

    appendFileSync(childPath, event({ type: 'task_complete', turn_id: 'child-turn' }))
    if (separatePolls) {
      await settle()
    }
    const failure = { error: { message: 'usage limit' } }
    appendFileSync(rootPath, event({ type: 'task_complete', turn_id: 'root-turn', ...failure }))
    await vi.waitFor(
      () =>
        expect(firstRow(desktop)).toMatchObject({
          state: 'done',
          mainAgent: { state: 'done', outcome: 'failure' }
        }),
      { timeout: 3_000 }
    )
    // Desktops derive a labelled Stop's outcome as success, so a failure goes out unlabelled.
    expect(published.at(-1)).toBeUndefined()
  })
})

// Shapes captured from Codex 0.164: a /side fork is its own session with no rollout.
const MAIN = '01a16f91-ac03-73f2-acdc-2bc83dbedce3'
const SIDE = '01a16f91-c78b-7420-b400-e3d4afc8626a'

describe('Codex /side chats', () => {
  it('keeps the main Codex turn working through a /side chat after Quirky restarts', async () => {
    const dir = tempDir('codex-side-thread-')
    const userDataPath = join(dir, 'user-data')
    const transcriptPath = join(dir, `rollout-${MAIN}.jsonl`)
    writeFileSync(transcriptPath, event({ type: 'task_started', turn_id: 'turn-main' }))
    const main = { session_id: MAIN, transcript_path: transcriptPath }
    const side = { session_id: SIDE, transcript_path: null }
    let server = await startHookServer({ env: 'production', userDataPath })
    const send = (payload: Payload) => hookPoster(server, 'codex')(payload)
    const post = async (payload: Payload): Promise<void> => {
      await send(payload)
      expect(firstRow(server)).toMatchObject({
        state: 'working',
        prompt: 'main task',
        providerSession: { id: MAIN }
      })
    }
    await send({ ...main, hook_event_name: 'SessionStart', source: 'startup' })
    await post({
      ...main,
      hook_event_name: 'UserPromptSubmit',
      turn_id: 'turn-main',
      prompt: 'main task'
    })
    await post({ ...side, hook_event_name: 'SessionStart', source: 'fork' })
    // Terminals outlive the app, so the side chat continues while every listener cache starts empty.
    server.stop()
    server = await startHookServer({ env: 'production', userDataPath })
    await post({
      ...side,
      hook_event_name: 'UserPromptSubmit',
      turn_id: 'turn-side',
      prompt: 'side chat'
    })
    await post({ ...side, hook_event_name: 'SessionStart', source: 'compact' })
    await post({ ...side, hook_event_name: 'Stop', turn_id: 'turn-side' })
    await send({ ...main, hook_event_name: 'Stop', turn_id: 'turn-main' })
    expect(firstRow(server)).toMatchObject({ state: 'done' })
  })

  it('lets a new ephemeral Codex conversation take over a pane whose last turn finished', async () => {
    const dir = tempDir('codex-side-thread-')
    const { server, post } = await codexPane()
    const main = { session_id: MAIN, transcript_path: join(dir, 'rollout-main.jsonl') }
    await post({ ...main, hook_event_name: 'UserPromptSubmit', prompt: 'main task' })
    await post({ ...main, hook_event_name: 'Stop' })
    const next = { session_id: SIDE, transcript_path: null }
    await post({ ...next, hook_event_name: 'SessionStart', source: 'startup' })
    await post({ ...next, hook_event_name: 'UserPromptSubmit', prompt: 'next task' })
    expect(firstRow(server)).toMatchObject({
      state: 'working',
      prompt: 'next task',
      providerSession: { id: SIDE }
    })
  })
})

const CHILD_ID = '019fa65f-3144-7151-9c02-cff7a28f316f'
const SECOND_CHILD_ID = '019fa65f-3144-7151-9c02-cff7a28f3170'

const spawnLine = (threadId: string, agentPath: string) =>
  event({
    type: 'sub_agent_activity',
    occurred_at_ms: 1234,
    agent_thread_id: threadId,
    agent_path: agentPath,
    kind: 'started'
  })
const taskStarted = event({ type: 'task_started' })
const taskComplete = event({ type: 'task_complete' })

describe('AgentHookServer Codex subagent transcript polling', () => {
  async function spawnedChild() {
    const dir = tempDir('agent-hook-codex-subagent-')
    const parentPath = join(dir, 'rollout-parent.jsonl')
    const childPath = join(dir, `rollout-child-${CHILD_ID}.jsonl`)
    writeFileSync(parentPath, spawnLine(CHILD_ID, '/root/pr_review'))
    writeFileSync(childPath, taskStarted)
    const { server, post } = await codexPane()
    const spawned = () =>
      post({
        hook_event_name: 'PostToolUse',
        session_id: 'root-session',
        transcript_path: parentPath,
        tool_name: 'collaborationspawn_agent'
      })
    return { dir, parentPath, childPath, server, spawned }
  }

  const expectRoster = (server: AgentHookServer, length: number | undefined, timeout = 3_000) =>
    vi.waitFor(
      () => {
        const subagents = firstRow(server)?.subagents
        if (length === undefined) {
          expect(subagents).toBeUndefined()
        } else {
          expect(subagents).toHaveLength(length)
        }
      },
      {
        timeout,
        interval: 50
      }
    )

  it('publishes rollout-only children and removes them after their task completes', async () => {
    const { childPath, server, spawned } = await spawnedChild()
    await spawned()
    expect(firstRow(server)?.subagents).toEqual([
      expect.objectContaining({ id: CHILD_ID, description: '/root/pr_review' })
    ])

    appendFileSync(childPath, taskComplete)
    await expectRoster(server, undefined, 2_000)
  })

  // Why: the poll re-arms off the object it just stored; if that identity ever drifts it stops after the first change.
  it('keeps polling across successive roster changes', async () => {
    const { dir, parentPath, childPath, server, spawned } = await spawnedChild()
    const secondChildPath = join(dir, `rollout-child-${SECOND_CHILD_ID}.jsonl`)
    writeFileSync(secondChildPath, taskStarted)
    await spawned()
    expect(firstRow(server)?.subagents).toHaveLength(1)

    appendFileSync(parentPath, spawnLine(SECOND_CHILD_ID, '/root/perf_audit'))
    await expectRoster(server, 2)

    appendFileSync(childPath, taskComplete)
    appendFileSync(secondChildPath, taskComplete)
    await expectRoster(server, undefined)
  })

  // Why: a nested non-codex CLI inherits the pane's QUIRKY_PANE_KEY, so its hook must not tear down the codex poll.
  it('keeps polling when a nested non-codex hook lands on the same pane', async () => {
    const { dir, childPath, server, spawned } = await spawnedChild()
    await spawned()
    expect(firstRow(server)?.subagents).toHaveLength(1)

    await hookPoster(
      server,
      'copilot'
    )({
      hook_event_name: 'Stop',
      session_id: 'nested-session',
      transcript_path: join(dir, 'nested-copilot-transcript.jsonl')
    })
    // The nested completion is suppressed, so the pane is still the same live codex turn.
    expect(firstRow(server)?.agentType).toBe('codex')
    expect(firstRow(server)?.subagents).toHaveLength(1)

    appendFileSync(childPath, taskComplete)
    await expectRoster(server, undefined)
  })
})

describe('Codex recorded turn interruption', () => {
  it.each([false, true])('settles the lead and preserves child work: %s', async (withChild) => {
    const dir = tempDir('codex-turn-interruption-')
    const transcriptPath = join(dir, 'rollout-root.jsonl')
    const childPath = join(dir, 'rollout-child-child-1.jsonl')
    writeFileSync(transcriptPath, event({ type: 'task_started', turn_id: 'turn-1' }))
    if (withChild) {
      appendFileSync(
        transcriptPath,
        event({
          type: 'sub_agent_activity',
          agent_thread_id: 'child-1',
          kind: 'started',
          agent_path: '/root/child',
          occurred_at_ms: Date.now()
        })
      )
      writeFileSync(childPath, taskStarted)
    }
    const server = await startHookServer()
    const post = hookPoster(server, 'codex', {}, { worktreeId: 'folder-1' })
    await post({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'main-session',
      prompt: 'main task',
      transcript_path: transcriptPath
    })
    const beforeSide = firstRow(server)
    for (const hookEventName of ['SessionStart', 'UserPromptSubmit', 'Stop']) {
      await post({
        hook_event_name: hookEventName,
        session_id: 'side-session',
        transcript_path: null,
        prompt: 'side chat'
      })
      expect(firstRow(server)).toEqual(beforeSide)
    }
    const baseline = firstRow(server)
    for (const intent of ['ctrl-c', 'plain-escape'] as const) {
      for (const inputCount of [1, 2]) {
        expect(server.inferInterrupt({ ...inferenceBaseline(server), intent, inputCount })).toBe(
          false
        )
        expect(firstRow(server)).toEqual(baseline)
      }
    }
    await settle(600)
    expect(firstRow(server).state).toBe('working')
    appendFileSync(
      transcriptPath,
      event({ type: 'turn_aborted', turn_id: 'turn-1', reason: 'interrupted' })
    )
    await vi.waitFor(
      () => {
        expect(firstRow(server)).toMatchObject({
          state: withChild ? 'working' : 'done',
          mainAgent: { state: 'done', outcome: 'cancellation' }
        })
      },
      { timeout: 2_000 }
    )
    if (withChild) {
      expect(firstRow(server).interrupted).toBeUndefined()
      appendFileSync(childPath, taskComplete)
      await vi.waitFor(
        () =>
          expect(firstRow(server)).toMatchObject({
            state: 'done',
            interrupted: true,
            mainAgent: { state: 'done', outcome: 'cancellation' }
          }),
        { timeout: 2_000 }
      )
    } else {
      expect(firstRow(server).interrupted).toBe(true)
    }
  })
})
