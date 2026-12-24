// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from './plugin-manifest'
import { FakeWorkstreamsProvider } from '../../../plugins/pipelines/src/contracts/fake-workstreams-provider'
import { PipelineEngine } from '../../../plugins/pipelines/src/engine/pipeline-engine'
import { PipelineRunStore } from '../../../plugins/pipelines/src/engine/run-store'
import { createFakeScopePort } from '../../../plugins/pipelines/src/engine/scope-port'
import type { GateExecutionPorts } from '../../../plugins/pipelines/src/gates/gate-evaluator'
import { DefinitionLibrary } from '../../../plugins/pipelines/src/library/definition-library'
import { OneOffCoordinator } from '../../../plugins/pipelines/src/one-off/one-off-coordinator'
import { PipelinesDb } from '../../../plugins/pipelines/src/store/pipelines-db'

const source = readFileSync('plugins/pipelines/src/ui/pipelines.js', 'utf8').replace(
  /^import .*\n/gm,
  ''
)
const html = readFileSync('plugins/pipelines/src/ui/pipelines.html', 'utf8')
const workspaceId = 'worktree:shopscout::/workspaces/used-near-me'
const goal = 'a button that copies an answer, with its links and prices'
const invoke = vi.fn()
let navigate: (target: Record<string, string>) => Promise<void>
let restore: (saved: Record<string, string>) => void
let activeRunId: string | null = null
let refuse = false
let oneOff = false
let stopped = false

async function open() {
  document.body.innerHTML = html
  new Function('invoke', 'onPanelSlot', 'registerView', 'pickLocale', source)(
    invoke,
    (handler: typeof navigate) => {
      navigate = handler
    },
    (_version: number, _capture: () => unknown, handler: typeof restore) => {
      restore = handler
    },
    () => ({ noRuns: 'No pipeline runs recorded for this project yet.' })
  )
  await vi.waitFor(() => expect(document.querySelectorAll('.list-item')).toHaveLength(2))
}

function button(text: string) {
  const found = [...document.querySelectorAll('button')].find((node) => node.textContent === text)
  if (!found) {
    throw new Error(`Missing button: ${text}`)
  }
  return found
}

beforeEach(() => {
  activeRunId = null
  refuse = false
  oneOff = false
  stopped = false
  invoke.mockReset().mockImplementation(async (command, input) => {
    if (command === 'panel.projects') {
      return {
        projects: [
          { key: 'project:digest', label: 'workday-digest-service' },
          { key: 'project:shopscout', label: 'workday-shopscout' },
          { key: 'folder:notes', label: 'Notes' }
        ]
      }
    }
    if (input.view === 'overview') {
      return {
        definitions: ['bug-fix', 'feature'].map((id) => ({
          id,
          name: id === 'feature' ? 'Feature' : 'Bug fix',
          revision: 1,
          valid: true,
          archivedAt: null,
          definition: {
            stages: (id === 'feature'
              ? ['Discovery', 'Tech spec', 'Implement', 'Simplify', 'Review', 'Draft PR']
              : ['Reproduce', 'Fix', 'Review', 'Draft PR']
            ).map((name) => ({
              name,
              gate: { kind: name === 'Discovery' ? 'approval' : 'evidence' }
            }))
          }
        })),
        scopes: [{ scopeId: 'ws_fea51022d66d', name: 'Mute a repository' }],
        workstreams: { available: true },
        runs: {
          runs: activeRunId
            ? [
                {
                  runId: activeRunId,
                  scopeId: 'ws_fea51022d66d',
                  status: 'running',
                  pipelineName: 'Feature'
                }
              ]
            : []
        }
      }
    }
    if (input.action === 'oneOff.preflight') {
      return {
        workspaceKind: 'git',
        activeRunId,
        warnings: [],
        pipelines: ['bug-fix', 'feature'].map((id) => ({
          id,
          available: true,
          blockedReason: null
        }))
      }
    }
    if (input.action === 'oneOff.start' || input.action === 'run.apply') {
      stopped = false
      return refuse
        ? { status: 'refused', reason: 'scope_denied' }
        : { status: 'started', run: { runId: 'run-1' } }
    }
    if (input.action === 'oneOff.stop' || input.action === 'run.stop') {
      if (refuse) {
        throw new Error('scope_denied')
      }
      stopped = true
      activeRunId = null
      return { runId: 'run-1', status: 'stopped' }
    }
    if (input.view === 'run-detail') {
      return {
        run: {
          runId: 'run-1',
          pipelineName: 'Feature',
          status: stopped ? 'stopped' : 'running',
          oneOff: oneOff ? { workspaceId } : null
        },
        stages: []
      }
    }
    throw new Error('Unexpected panel call')
  })
})
afterEach(() => {
  document.body.innerHTML = ''
})

it.each(['pipelines', 'workstreams'])(
  'ships a valid %s manifest for the scoped launch flow',
  (name) => {
    const manifest = readFileSync(`plugins/${name}/quirky-plugin.json`, 'utf8').replace(
      '__FIRST_V2_HOST__',
      '2026.1216.1'
    )
    expect(pluginManifestSchema.safeParse(JSON.parse(manifest)).success).toBe(true)
  }
)

it.each(['git', 'folder', 'unavailable'] as const)(
  `does not claim a %s workspace for the recorded request "${goal}" without worker dispatch`,
  async (kind) => {
    const db = new PipelinesDb(':memory:', { inMemory: true })
    try {
      const library = new DefinitionLibrary(db, { persistFiles: false })
      const runs = new PipelineRunStore(db)
      const scope = createFakeScopePort(new FakeWorkstreamsProvider())
      const gates: GateExecutionPorts = {
        async readWorkspaceState() {
          if (kind === 'folder') {
            return { state: 'folder', activeSessions: 0 }
          }
          if (kind === 'unavailable') {
            return { state: 'unavailable', reason: 'peer_offline' }
          }
          return {
            state: 'git',
            headOid: 'b'.repeat(40),
            dirty: false,
            dirtyPaths: [],
            branch: 'shopscout-used-local',
            activeSessions: 0
          }
        },
        async runSnapshot() {
          throw new Error('No execution expected while choosing a target')
        }
      }
      const engine = new PipelineEngine({ runs, library, scope, gates })
      const coordinator = new OneOffCoordinator({ runs, library, scope, gates, engine })
      const preflight = vi.spyOn(coordinator, 'preflight')
      const start = vi.spyOn(coordinator, 'start')
      const acquire = vi.spyOn(scope, 'acquire')
      const implementation = invoke.getMockImplementation()!
      invoke.mockImplementation((command, input) => {
        if (input?.action === 'oneOff.preflight') {
          return coordinator.preflight(input.projectKey, input.payload)
        }
        if (input?.action === 'oneOff.start') {
          return coordinator.start(input.projectKey, input.payload)
        }
        return implementation(command, input)
      })
      await open()
      await navigate({
        slotId: 'workspace-run-pipeline',
        projectKey: 'project:shopscout',
        resourceId: workspaceId
      })
      expect(preflight).toHaveBeenCalledWith('project:shopscout', { workspaceId })
      expect(document.querySelector<HTMLSelectElement>('#project-scope')?.value).toBe(
        'project:shopscout'
      )
      expect(document.querySelector('option[value="workspace"]')).toBeNull()
      expect(document.querySelector('#pipeline-goal')).toBeNull()
      expect(document.body.textContent).toContain(
        "A pipeline can't start directly in used-near-me from here yet."
      )
      if (kind === 'unavailable') {
        expect(document.body.textContent).toContain("This workspace can't be reached from here.")
      }
      expect(button('Feature (r1)').getAttribute('aria-current')).toBe('true')
      button('Run pipeline').click()
      expect(start).not.toHaveBeenCalled()
      expect(acquire).not.toHaveBeenCalled()
      expect(runs.getActiveOneOffByWorkspace('project:shopscout', workspaceId)).toBeNull()
      expect(button('Run pipeline').disabled).toBe(true)
      if (kind === 'git') {
        const existing = await coordinator.start('project:shopscout', {
          operationId: 'recorded-copy-answer-request',
          workspaceId,
          workspaceLabel: 'used-near-me',
          pipelineId: 'feature',
          goal,
          startedBy: 'user'
        })
        expect(existing.status).toBe('started')
        if (existing.status !== 'started') {
          throw new Error('Expected the existing workspace run')
        }
        const stop = vi.spyOn(coordinator, 'stop')
        invoke.mockImplementation((command, input) => {
          if (input?.view === 'overview') {
            return Promise.resolve(implementation(command, input)).then((data) => ({
              ...data,
              runs: runs.history.listRuns(input.projectKey, { limit: 25 })
            }))
          }
          if (input?.view === 'run-detail') {
            return runs.history.getRunDetail(input.projectKey, input.runId)
          }
          if (input?.action === 'oneOff.stop') {
            return coordinator.stop(input.projectKey, input.payload.runId)
          }
          return implementation(command, input)
        })
        await navigate({
          slotId: 'workspace-pipeline-runs',
          projectKey: 'project:shopscout',
          resourceId: workspaceId
        })
        document.querySelector<HTMLButtonElement>('.list-item')!.click()
        await vi.waitFor(() => expect(button('Stop pipeline').disabled).toBe(false))
        button('Stop pipeline').click()
        await vi.waitFor(() =>
          expect(runs.getRun('project:shopscout', existing.run.runId)?.status).toBe('stopped')
        )
        expect(stop).toHaveBeenCalledWith('project:shopscout', existing.run.runId)
        expect(runs.getActiveOneOffByWorkspace('project:shopscout', workspaceId)).toBeNull()
        await vi.waitFor(() => expect(document.body.textContent).not.toContain('Stop pipeline'))
      }
    } finally {
      db.close()
    }
  }
)

it('applies Feature to the held Mute a repository workstream and displays a refused launch', async () => {
  refuse = true
  await open()
  button('Feature (r1)').click()
  const target = document.querySelector<HTMLSelectElement>('[aria-label="Run on"]')!
  target.value = 'ws_fea51022d66d'
  target.dispatchEvent(new Event('change'))
  button('Run pipeline').click()
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      'Quirky could not authorize this action. Reopen Pipelines in the desktop app and try again.'
    )
  )
  expect(invoke).toHaveBeenCalledWith('panel.action', {
    projectKey: 'project:digest',
    action: 'run.apply',
    payload: {
      scopeId: 'ws_fea51022d66d',
      pipelineId: 'feature',
      operationId: expect.any(String)
    }
  })
  expect(button('Run pipeline').disabled).toBe(false)
})

it('blocks a workstream with an active pipeline and preserves choices against late restoration', async () => {
  activeRunId = 'running-1'
  await open()
  button('Feature (r1)').click()
  const target = document.querySelector<HTMLSelectElement>('[aria-label="Run on"]')!
  target.value = 'ws_fea51022d66d'
  target.dispatchEvent(new Event('change'))
  restore({ projectKey: 'project:shopscout', tab: 'library', selectedId: 'bug-fix' })
  expect(document.querySelector<HTMLSelectElement>('#project-scope')?.value).toBe('project:digest')
  expect(button('Feature (r1)').getAttribute('aria-current')).toBe('true')
  expect(button('Run pipeline').disabled).toBe(true)
  expect(document.body.textContent).toContain('already running here')
})

it('names folder workspaces without exposing their ids', async () => {
  await open()
  await navigate({
    slotId: 'workspace-run-pipeline',
    projectKey: 'folder:notes',
    resourceId: 'folder:notes'
  })
  expect(document.body.textContent).toContain(
    "A pipeline can't start directly in Notes from here yet."
  )
  expect(document.body.textContent).not.toContain('folder:notes')
})

it.each([false, true])('stops a running pipeline in history (one-off: %s)', async (isOneOff) => {
  oneOff = isOneOff
  activeRunId = 'run-1'
  await open()
  button('Run History').click()
  document.querySelector<HTMLButtonElement>('.list-item')!.click()
  await vi.waitFor(() => expect(button('Stop pipeline').disabled).toBe(false))
  button('Stop pipeline').click()
  await vi.waitFor(() => expect(stopped).toBe(true))
  expect(invoke).toHaveBeenCalledWith('panel.action', {
    projectKey: 'project:digest',
    action: isOneOff ? 'oneOff.stop' : 'run.stop',
    payload: { runId: 'run-1' }
  })
  await vi.waitFor(() => expect(document.body.textContent).not.toContain('Stop pipeline'))
})

it('creates a fresh launch operation after stopping a run without changing selections', async () => {
  await open()
  button('Feature (r1)').click()
  const target = document.querySelector<HTMLSelectElement>('[aria-label="Run on"]')!
  target.value = 'ws_fea51022d66d'
  target.dispatchEvent(new Event('change'))
  button('Run pipeline').click()
  await vi.waitFor(() => expect(button('Stop pipeline').disabled).toBe(false))
  button('Stop pipeline').click()
  await vi.waitFor(() => expect(document.body.textContent).not.toContain('Stop pipeline'))
  button('Library').click()
  button('Run pipeline').click()
  await vi.waitFor(() => expect(button('Stop pipeline').disabled).toBe(false))
  const launches = invoke.mock.calls.filter(([, input]) => input?.action === 'run.apply')
  expect(launches).toHaveLength(2)
  expect(launches[1]?.[1].payload.operationId).not.toBe(launches[0]?.[1].payload.operationId)
})

it('ignores late run details after switching projects instead of offering Stop in the wrong project', async () => {
  activeRunId = 'run-1'
  const implementation = invoke.getMockImplementation()!
  let finish!: (value: unknown) => void
  const pending = new Promise((resolve) => {
    finish = resolve
  })
  invoke.mockImplementation((command, input) =>
    input?.view === 'run-detail' ? pending : implementation(command, input)
  )
  await open()
  button('Run History').click()
  document.querySelector<HTMLButtonElement>('.list-item')!.click()
  const project = document.querySelector<HTMLSelectElement>('#project-scope')!
  project.value = 'project:shopscout'
  project.dispatchEvent(new Event('change'))
  finish({ run: { runId: 'run-1', pipelineName: 'Feature', status: 'running' }, stages: [] })
  await pending
  await Promise.resolve()
  expect(document.body.textContent).not.toContain('Stop pipeline')
  expect(document.querySelector<HTMLSelectElement>('#project-scope')?.value).toBe(
    'project:shopscout'
  )
})

it('removes the previous project Stop control before waiting for the new overview', async () => {
  activeRunId = 'run-1'
  await open()
  button('Run History').click()
  document.querySelector<HTMLButtonElement>('.list-item')!.click()
  await vi.waitFor(() => expect(button('Stop pipeline').disabled).toBe(false))
  const implementation = invoke.getMockImplementation()!
  let finish!: (value: unknown) => void
  const pending = new Promise((resolve) => {
    finish = resolve
  })
  invoke.mockImplementation((command, input) =>
    input?.view === 'overview' ? pending : implementation(command, input)
  )
  const project = document.querySelector<HTMLSelectElement>('#project-scope')!
  project.value = 'project:shopscout'
  project.dispatchEvent(new Event('change'))
  expect(document.body.textContent).not.toContain('Stop pipeline')
  finish(await implementation('panel.read', { projectKey: 'project:shopscout', view: 'overview' }))
  await pending
})

it('keeps a stop refusal visible and allows retry', async () => {
  refuse = true
  activeRunId = 'run-1'
  await open()
  button('Run History').click()
  document.querySelector<HTMLButtonElement>('.list-item')!.click()
  await vi.waitFor(() => expect(button('Stop pipeline').disabled).toBe(false))
  button('Stop pipeline').click()
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('could not authorize')
  )
  expect(stopped).toBe(false)
  expect(button('Stop pipeline').disabled).toBe(false)
})

it('opens workspace history without requiring a launch and drops the workspace on project change', async () => {
  await open()
  await navigate({
    slotId: 'workspace-pipeline-runs',
    projectKey: 'project:shopscout',
    resourceId: workspaceId
  })
  expect(document.body.textContent).toContain('No pipeline runs recorded')
  const project = document.querySelector<HTMLSelectElement>('#project-scope')!
  project.value = 'project:digest'
  project.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(button('Library')).toBeTruthy())
  button('Library').click()
  expect(document.querySelector('#pipeline-goal')).toBeNull()
})

it('keeps Feature across a project change and sends what I want with the run (round 29)', async () => {
  const implementation = invoke.getMockImplementation()!
  const wrk230 = 'WRK2-30: "Save this day" button on the day page keeps that day as a text file'
  invoke.mockImplementation(async (command, input) => {
    const data = await implementation(command, input)
    return input?.view === 'overview' && input.projectKey === 'project:digest'
      ? { ...data, scopes: [{ scopeId: 'ws_wrk2_30', name: wrk230 }] }
      : data
  })
  await open()
  await navigate({
    slotId: 'workspace-run-pipeline',
    projectKey: 'project:shopscout',
    resourceId: 'worktree:shopscout::/workspaces/wrk6-30-save-picked-offers'
  })
  await vi.waitFor(() => expect(button('Feature (r1)').getAttribute('aria-current')).toBe('true'))
  expect(document.querySelector('.launch-form textarea')).not.toBeNull()
  const project = document.querySelector<HTMLSelectElement>('#project-scope')!
  project.value = 'project:digest'
  project.dispatchEvent(new Event('change'))
  await vi.waitFor(() =>
    expect(document.querySelector('[aria-label="Run on"]')?.textContent).toContain(wrk230)
  )
  expect(button('Feature (r1)').getAttribute('aria-current')).toBe('true')
  const target = document.querySelector<HTMLSelectElement>('[aria-label="Run on"]')!
  target.value = 'ws_wrk2_30'
  target.dispatchEvent(new Event('change'))
  const request = document.querySelector<HTMLTextAreaElement>('.launch-form textarea')!
  request.value = 'Save this day as a text file from the day page'
  request.dispatchEvent(new Event('input'))
  button('Run pipeline').click()
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith('panel.action', {
      projectKey: 'project:digest',
      action: 'run.apply',
      payload: {
        scopeId: 'ws_wrk2_30',
        pipelineId: 'feature',
        operationId: expect.any(String),
        goal: 'Save this day as a text file from the day page'
      }
    })
  )
})

it('says why a workstream start failed instead of asking for a refresh', async () => {
  const implementation = invoke.getMockImplementation()!
  const reason =
    'This workstream has a workspace Pipelines can\'t read: "wrk2-30". It is probably in another project. Start one run per project with "Run pipeline…" on a new workspace in each project.'
  invoke.mockImplementation(async (command, input) => {
    if (input?.action === 'run.apply') {
      throw new Error(reason)
    }
    return implementation(command, input)
  })
  await open()
  button('Feature (r1)').click()
  const target = document.querySelector<HTMLSelectElement>('[aria-label="Run on"]')!
  target.value = 'ws_fea51022d66d'
  target.dispatchEvent(new Event('change'))
  button('Run pipeline').click()
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe(reason))
})
