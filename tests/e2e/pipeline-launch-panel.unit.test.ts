// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../src/shared/plugins/plugin-manifest'
import { FakeWorkstreamsProvider } from '../../plugins/pipelines/src/contracts/fake-workstreams-provider'
import { PipelineEngine } from '../../plugins/pipelines/src/engine/pipeline-engine'
import { OneOffCoordinator } from '../../plugins/pipelines/src/one-off/one-off-coordinator'
import { PipelineRunStore } from '../../plugins/pipelines/src/engine/run-store'
import { createFakeScopePort } from '../../plugins/pipelines/src/engine/scope-port'
import type { GateExecutionPorts } from '../../plugins/pipelines/src/gates/gate-evaluator'
import { DefinitionLibrary } from '../../plugins/pipelines/src/library/definition-library'
import { PipelinesDb } from '../../plugins/pipelines/src/store/pipelines-db'
import { openPipelinesPanel } from './helpers/pipelines-panel-document'

const workspaceId = 'worktree:shopscout::/workspaces/used-near-me'
const goal = 'a button that copies an answer, with its links and prices'
const invoke = vi.fn()
let navigate: ReturnType<typeof openPipelinesPanel>['navigate']
let restore: ReturnType<typeof openPipelinesPanel>['restore']
let activeRunId: string | null = null
let refuse = false
let oneOff = false
let stopped = false
let testChecks: unknown[] = []

async function open() {
  ;({ navigate, restore } = openPipelinesPanel(invoke))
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
  testChecks = []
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
    if (input.view === 'test-commands') {
      return { checks: testChecks }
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

function typeGoal(text: string) {
  const box = document.querySelector<HTMLTextAreaElement>('textarea')!
  box.value = text
  box.dispatchEvent(new Event('input'))
}

it.each(['git', 'folder', 'unavailable'] as const)(
  `starts "${goal}" on the right-clicked %s workspace only when it can run there`,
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
            dirty: true,
            dirtyPaths: ['src/search.ts'],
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
      const stop = vi.spyOn(coordinator, 'stop')
      const startWorker = vi.spyOn(scope, 'startWorker')
      const implementation = invoke.getMockImplementation()!
      invoke.mockImplementation((command, input) => {
        if (input?.action === 'oneOff.preflight') {
          return coordinator.preflight(input.projectKey, input.payload)
        }
        if (input?.action === 'oneOff.start') {
          return coordinator.start(input.projectKey, { ...input.payload, startedBy: 'user' })
        }
        if (input?.action === 'oneOff.stop') {
          return coordinator.stop(input.projectKey, input.payload.runId)
        }
        if (input?.view === 'overview') {
          return Promise.resolve(implementation(command, input)).then((data) => ({
            ...data,
            runs: runs.history.listRuns(input.projectKey, { limit: 25 })
          }))
        }
        if (input?.view === 'run-detail') {
          return runs.history.getRunDetail(input.projectKey, input.runId)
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
      const target = document.querySelector<HTMLSelectElement>('[aria-label="Run on"]')!
      expect(target.value).toBe('workspace')
      expect(target.selectedOptions[0]?.textContent).toBe('used-near-me')
      expect(document.body.textContent).not.toContain("can't start directly")
      expect(button('Feature (r1)').getAttribute('aria-current')).toBe('true')
      expect(button('Run pipeline').disabled).toBe(true)
      typeGoal(goal)
      if (kind === 'unavailable') {
        expect(document.body.textContent).toContain("This workspace can't be reached from here.")
      }
      if (kind === 'folder') {
        expect(document.body.textContent).toContain(
          'Feature needs a git worktree, and used-near-me is a folder. Choose another pipeline.'
        )
      }
      if (kind !== 'git') {
        expect(button('Run pipeline').disabled).toBe(true)
        button('Run pipeline').click()
        expect(start).not.toHaveBeenCalled()
        expect(startWorker).not.toHaveBeenCalled()
        expect(runs.getActiveOneOffByWorkspace('project:shopscout', workspaceId)).toBeNull()
        return
      }
      expect(document.body.textContent).toContain('Workspace has 1 uncommitted file(s).')
      expect(button('Run pipeline').disabled).toBe(false)
      button('Run pipeline').click()
      await vi.waitFor(() => expect(button('Stop pipeline').disabled).toBe(false))
      expect(start).toHaveBeenCalledWith('project:shopscout', {
        operationId: expect.any(String),
        pipelineId: 'feature',
        workspaceId,
        workspaceLabel: 'used-near-me',
        goal,
        startedBy: 'user'
      })
      const started = runs.getActiveOneOffByWorkspace('project:shopscout', workspaceId)
      expect(started?.oneOff?.goal).toBe(goal)
      expect(startWorker).toHaveBeenCalledTimes(1)
      expect(startWorker.mock.calls[0]![1]).toMatchObject({ role: 'work', agent: 'claude' })
      expect(startWorker.mock.calls[0]![1].prompt).toContain(goal)
      expect(started?.stages.discovery?.sessions).toMatchObject([{ outcome: 'running' }])
      button('Library').click()
      expect(document.body.textContent).toContain(
        'A pipeline is already running in used-near-me. Open Run History to see it.'
      )
      expect(button('Run pipeline').disabled).toBe(true)
      button('Run History').click()
      button('Stop pipeline').click()
      await vi.waitFor(() =>
        expect(runs.getRun('project:shopscout', started!.runId)?.status).toBe('stopped')
      )
      expect(stop).toHaveBeenCalledWith('project:shopscout', started!.runId)
      expect(runs.getActiveOneOffByWorkspace('project:shopscout', workspaceId)).toBeNull()
      await vi.waitFor(() => expect(document.body.textContent).not.toContain('Stop pipeline'))
    } finally {
      db.close()
    }
  }
)

it('says on each stage line whether it was verified, approved, accepted or skipped', async () => {
  const stage = (name: string, status: string, completion?: Record<string, unknown>) => ({
    stageId: name,
    name,
    status,
    attempts: 0,
    checks: [],
    completion
  })
  const implementation = invoke.getMockImplementation()!
  invoke.mockImplementation((command, input) =>
    input?.view === 'run-detail'
      ? Promise.resolve({
          run: { runId: 'run-1', pipelineName: 'Feature', status: 'completed' },
          stages: [
            stage('Tech spec', 'passed', { kind: 'review-unchecked' }),
            stage('Implement', 'passed', { kind: 'approved' }),
            stage('Simplify', 'skipped', { kind: 'skipped', reason: 'Small diff' }),
            stage('Review', 'passed', { kind: 'accepted' }),
            stage('Draft PR', 'passed', { kind: 'verified' }),
            // a run saved before stages said how they completed.
            stage('Older', 'passed')
          ]
        })
      : implementation(command, input)
  )
  activeRunId = 'run-1'
  await open()
  button('Run History').click()
  document.querySelector<HTMLButtonElement>('.list-item')!.click()
  await vi.waitFor(() =>
    expect(
      [...document.querySelectorAll('.stage-pill > div:first-child')].map(
        (line) => line.textContent?.split(' · attempts')[0]
      )
    ).toEqual([
      'Tech spec · passed · reviewer passed, independence not checked',
      'Implement · passed · approved by you, not verified',
      'Simplify · skipped · Small diff',
      'Review · passed · accepted with findings',
      'Draft PR · passed · verified',
      'Older · passed'
    ])
  )
})

it.each([
  ['unknown', 'Check Agent sessions, or stop this run.'],
  ['pending', 'Waiting for the agent to be confirmed.'],
  ['refused', 'The agent did not start: Worker limit reached'],
  ['confirmed', null]
] as const)('says in Run History when a launch is %s', async (state, notice) => {
  const implementation = invoke.getMockImplementation()!
  invoke.mockImplementation((command, input) =>
    input?.view === 'run-detail'
      ? Promise.resolve({
          run: { runId: 'run-1', pipelineName: 'Feature', status: 'running' },
          launch: { state, reason: 'Worker limit reached' },
          stages: []
        })
      : implementation(command, input)
  )
  activeRunId = 'run-1'
  document.body.innerHTML = html
  new Function('invoke', 'onPanelSlot', 'registerView', 'pickLocale', source)(
    invoke,
    () => {},
    () => {},
    () => pickLocale('en')
  )
  await vi.waitFor(() => expect(document.querySelectorAll('.list-item')).toHaveLength(2))
  button('Run History').click()
  document.querySelector<HTMLButtonElement>('.list-item')!.click()
  await vi.waitFor(() => expect(button('Stop pipeline')).toBeTruthy())
  const shown = [...document.querySelectorAll('[role="status"]')]
    .map((node) => node.textContent)
    .join(' ')
  if (notice) {
    expect(shown).toContain(notice)
  } else {
    expect(document.body.textContent).not.toContain('confirm')
  }
})

it('shows why the workspace refused a run and lets me press Run pipeline again', async () => {
  const implementation = invoke.getMockImplementation()!
  invoke.mockImplementation((command, input) =>
    input?.action === 'oneOff.start'
      ? Promise.resolve({
          status: 'refused',
          code: 'one_off_run_active',
          reason: 'Workspace already has an active one-off run.'
        })
      : implementation(command, input)
  )
  await open()
  await navigate({
    slotId: 'workspace-run-pipeline',
    projectKey: 'project:shopscout',
    resourceId: workspaceId
  })
  typeGoal(goal)
  button('Run pipeline').click()
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      'A pipeline is already running in used-near-me. Open Run History to see it.'
    )
  )
  expect(button('Run pipeline').disabled).toBe(false)
})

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
  const target = document.querySelector<HTMLSelectElement>('[aria-label="Run on"]')!
  expect(target.selectedOptions[0]?.textContent).toBe('Notes')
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

it('shows each project command before the run and saves a command for the project without one', async () => {
  testChecks = [
    {
      stageId: 'implement',
      stageName: 'Implement',
      members: [
        {
          label: 'web',
          repoKey: 'web-repo',
          command: {
            status: 'resolved',
            command: 'pnpm test',
            cwd: null,
            source: 'discovered',
            evidence: 'pnpm-lock.yaml'
          }
        },
        {
          label: 'search',
          repoKey: 'search-repo',
          command: {
            status: 'ambiguous',
            reason: 'Several test commands fit: pnpm test (pnpm-lock.yaml); pytest (pytest.ini).',
            candidates: ['pnpm test', 'pytest']
          }
        }
      ]
    }
  ]
  await open()
  await navigate({
    slotId: 'workspace-run-pipeline',
    projectKey: 'project:shopscout',
    resourceId: workspaceId
  })
  const section = () => document.querySelector<HTMLElement>('[aria-label="Test commands"]')!
  await vi.waitFor(() => expect(section().textContent).toContain('Implement · web'))
  expect(invoke).toHaveBeenCalledWith('panel.read', {
    projectKey: 'project:shopscout',
    view: 'test-commands',
    id: 'feature',
    workspaceId
  })
  expect(section().textContent).toContain(
    'pnpm testin the workspace folder · found in pnpm-lock.yaml'
  )
  expect(section().textContent).toContain('Several test commands fit')
  const type = (label: string, text: string) => {
    const input = [...section().querySelectorAll('details[open] label')]
      .find((node) => node.textContent === label)!
      .querySelector('input')!
    input.value = text
    input.dispatchEvent(new Event('input'))
  }
  type('Command', 'pytest')
  type('Folder (optional)', '../elsewhere')
  const implementation = invoke.getMockImplementation()!
  invoke.mockImplementation((command, input) =>
    input?.action === 'settings.saveTestCommand'
      ? input.payload.cwd.includes('..')
        ? Promise.reject(new Error('The folder must be inside the workspace.'))
        : Promise.resolve({ overrides: {} })
      : implementation(command, input)
  )
  const save = () =>
    section().querySelector<HTMLButtonElement>('details[open] .row-actions button')!.click()
  save()
  await vi.waitFor(() =>
    expect(section().querySelector('[role="alert"]')?.textContent).toContain('was not saved')
  )
  expect(section().querySelector<HTMLInputElement>('details[open] input')!.value).toBe('pytest')
  type('Folder (optional)', 'services/search')
  save()
  await vi.waitFor(() => expect(section().querySelector('[role="alert"]')).toBeNull())
  await vi.waitFor(() => expect(button('Archive').disabled).toBe(false))
  expect(invoke).toHaveBeenCalledWith('panel.action', {
    projectKey: 'project:shopscout',
    action: 'settings.saveTestCommand',
    payload: { repoKey: 'search-repo', command: 'pytest', cwd: 'services/search' }
  })
})

it('keeps the cursor in the request while test commands load, and drops them with the workstream', async () => {
  testChecks = [
    {
      stageId: 'implement',
      stageName: 'Implement',
      members: [
        {
          label: 'web',
          repoKey: 'web-repo',
          command: {
            status: 'resolved',
            command: 'pnpm test',
            cwd: null,
            source: 'discovered',
            evidence: 'pnpm-lock.yaml'
          }
        }
      ]
    }
  ]
  let answer = () => {}
  const answered = new Promise<void>((resolve) => {
    answer = resolve
  })
  const implementation = invoke.getMockImplementation()!
  invoke.mockImplementation(async (command, input) => {
    if (input.view === 'test-commands') {
      await answered
    }
    return implementation(command, input)
  })
  await open()
  const chooseWorkstream = (scopeId: string) => {
    const target = document.querySelector<HTMLSelectElement>('[aria-label="Run on"]')!
    target.value = scopeId
    target.dispatchEvent(new Event('change'))
  }
  const section = () => document.querySelector('[aria-label="Test commands"]')
  chooseWorkstream('ws_fea51022d66d')
  expect(section()?.textContent).toContain('Checking test commands')
  const request = document.querySelector<HTMLTextAreaElement>('textarea')!
  request.focus()
  typeGoal('Keep the filters')

  answer()
  await vi.waitFor(() => expect(section()?.textContent).toContain('pnpm test'))
  expect(document.activeElement).toBe(request)
  expect(document.querySelector('textarea')!.value).toBe('Keep the filters')

  chooseWorkstream('')
  expect(section()).toBeNull()
})
