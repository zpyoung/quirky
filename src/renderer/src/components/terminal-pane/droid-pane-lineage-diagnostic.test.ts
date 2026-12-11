import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { AgentHookServer } from '../../../../main/agent-hooks/server'
import { buildBody, PANE } from '../../../../main/agent-hooks/server.test-fixtures'
import type { EnrichedAgentHookEventPayload } from '../../../../main/agent-hooks/server/server-types'
import { createAgentCompletionCoordinator } from './agent-completion-coordinator'
import type { AgentCompletionCoordinator } from './agent-completion-coordinator-types'
import {
  HOOK_DONE_QUIET_MS,
  useAgentCompletionCoordinatorLifecycle
} from './agent-completion-coordinator-test-harness'

class DiagnosticServer extends AgentHookServer {
  fenceLaunch() {
    this.restartedStatusLaunchTokenHashByPaneKey.set(PANE, {
      hash: createHash('sha256').update('fixture-launch').digest('hex')
    })
  }

  post(payload: Record<string, unknown>, launchToken: string) {
    const { event, onAccepted } = this.normalizeLocalHookPayload(
      'droid',
      buildBody(payload, { launchToken })
    )
    if (event && this.getAgentStatusDisposition(PANE, event) === 'accept') {
      return this.applyNormalizedStatus(event, onAccepted)
    }
  }
}

const ROOT = '11111111-1111-4111-8111-111111111112'
const CHILD = '11111111-1111-4111-8111-111111111113'
const FOREIGN = '11111111-1111-4111-8111-111111111114'
const NOW = 1_700_000_000_000

type DiagnosticFixture = {
  coordinator: AgentCompletionCoordinator
  host: DiagnosticServer
  completion: Mock
  lifecycle: Mock
  post: (
    payload: Record<string, unknown>,
    launchToken?: string
  ) => EnrichedAgentHookEventPayload | undefined
}

function fixture(): DiagnosticFixture {
  const host = new DiagnosticServer()
  const completion = vi.fn()
  const lifecycle = vi.fn()
  const coordinator = createAgentCompletionCoordinator({
    paneKey: PANE,
    statusLane: 'hook',
    getPtyId: () => 'fixture-pty',
    inspectProcess: vi.fn(),
    dispatchCompletion: completion,
    dispatchHookLifecycle: lifecycle,
    isLive: () => true
  })
  const post = (payload: Record<string, unknown>, launchToken = 'fixture-launch') => {
    const row = host.post(payload, launchToken)
    if (row) {
      coordinator.observeHookStatus({
        ...row.payload,
        stateStartedAt: row.stateStartedAt,
        turnEndedAt: row.turnEndedAt,
        turnEndDisposition: row.turnEndDisposition
      })
    }
    return row
  }
  return { coordinator, host, completion, lifecycle, post }
}

const prompt = (text: string) => ({
  hook_event_name: 'UserPromptSubmit',
  session_id: ROOT,
  prompt: text
})
const stop = (id: string) => ({ hook_event_name: 'Stop', session_id: id, stop_hook_active: false })

function expectRendererDone(f: DiagnosticFixture, prompt: string) {
  vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)
  expect(f.lifecycle).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'done', prompt }))
  expect(f.completion).toHaveBeenCalledTimes(1)
}

describe('QRK-259 diagnostic on unmodified product code', () => {
  useAgentCompletionCoordinatorLifecycle()
  const fixtures: DiagnosticFixture[] = []
  function setup() {
    vi.setSystemTime(NOW)
    const f = fixture()
    fixtures.push(f)
    return f
  }
  afterEach(() => {
    for (const f of fixtures.splice(0)) {
      f.coordinator.dispose()
    }
  })

  it('keeps typed SubagentStop out of parent lifecycle; the actual parent Stop is identified', () => {
    const f = setup()
    f.post(prompt('parent'))
    expect(
      f.post({
        hook_event_name: 'SubagentStop',
        session_id: CHILD,
        calling_session_id: ROOT,
        stop_hook_active: false
      })
    ).toBeUndefined()
    vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)
    expect(f.host.getStatusSnapshotForPane(PANE)[0]?.state).toBe('working')
    expect(f.completion).not.toHaveBeenCalled()
    expect(f.post(stop(ROOT))).toMatchObject({
      payload: { state: 'done', prompt: 'parent' },
      providerSession: { id: ROOT },
      turnEndDisposition: 'identified'
    })
    expectRendererDone(f, 'parent')
  })

  it('keeps a legacy worker Stop out while its scratch transcript relates it to the open parent', () => {
    const f = setup()
    f.post(prompt('parent'))
    const dir = mkdtempSync(join(tmpdir(), 'quirky-droid-lineage-'))
    try {
      const path = join(dir, `${CHILD}.jsonl`)
      writeFileSync(
        path,
        `${JSON.stringify({ type: 'session_start', id: CHILD, callingSessionId: ROOT })}\n`
      )
      expect(f.post({ ...stop(CHILD), transcript_path: path })).toBeUndefined()
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)
      expect(f.host.getStatusSnapshotForPane(PANE)[0]?.providerSession?.id).toBe(ROOT)
      expect(f.completion).not.toHaveBeenCalled()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not consume typed caller metadata from SessionStart and erases the parent prompt cache', () => {
    const f = setup()
    f.post(prompt('parent'))
    f.post({ hook_event_name: 'SessionStart', session_id: CHILD, calling_session_id: ROOT })
    expect(f.post(stop(ROOT))?.payload).toMatchObject({ state: 'done', prompt: '' })
  })

  it('rejects a Stop from a different launch when the pane already has a launch fence', () => {
    const f = setup()
    f.host.fenceLaunch()
    f.post(prompt('parent'))
    expect(f.post(stop(ROOT), 'superseded-launch')).toBeUndefined()
    vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)
    expect(f.host.getStatusSnapshotForPane(PANE)[0]?.state).toBe('working')
    expect(f.completion).not.toHaveBeenCalled()
    expect(f.post(stop(ROOT))?.turnEndDisposition).toBe('identified')
    expectRendererDone(f, 'parent')
  })

  it('publishes a foreign Stop as done even when its host turn end is ambiguous', () => {
    const f = setup()
    f.post(prompt('parent'))
    expect(f.post(stop(FOREIGN))).toMatchObject({
      payload: { state: 'done', prompt: 'parent' },
      providerSession: { id: FOREIGN },
      turnEndDisposition: 'ambiguous'
    })
    expectRendererDone(f, 'parent')
  })

  it('mints an identified parent turn end from a Stop with missing session evidence', () => {
    const f = setup()
    f.post(prompt('parent'))
    expect(f.post({ hook_event_name: 'Stop' })).toMatchObject({
      turnEndDisposition: 'identified',
      hostTurn: { owner: `droid:${ROOT}` }
    })
    expectRendererDone(f, 'parent')
  })

  it('settles the newer renderer turn from the old Stop replay in the same session and launch', () => {
    const f = setup()
    const oldStop = stop(ROOT)
    f.post(prompt('first'))
    expect(f.post(oldStop)?.turnEndDisposition).toBe('identified')
    expectRendererDone(f, 'first')
    f.completion.mockClear()
    f.post(prompt('second'))
    vi.advanceTimersByTime(1)
    expect(f.post(oldStop)).toMatchObject({
      payload: { state: 'done', prompt: 'second' },
      turnEndDisposition: 'identified'
    })
    expectRendererDone(f, 'second')
  })

  it('maps a generic idle message to renderer done without a provider turn receipt', () => {
    const f = setup()
    f.post(prompt('parent'))
    const row = f.post({
      hook_event_name: 'Notification',
      session_id: ROOT,
      notification_type: 'idle_prompt',
      message: 'Factory CLI is waiting for your input'
    })
    expect(row?.turnEndedAt).toBeUndefined()
    expect(row?.payload.state).toBe('done')
    expectRendererDone(f, 'parent')
  })
})
