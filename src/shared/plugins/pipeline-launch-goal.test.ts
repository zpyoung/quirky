// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { beforeEach, expect, it, vi } from 'vitest'

const source = readFileSync('plugins/pipelines/src/ui/pipelines.js', 'utf8').replace(
  /^import .*\n/gm,
  ''
)
const html = readFileSync('plugins/pipelines/src/ui/pipelines.html', 'utf8')
const wrk230 = 'WRK2-30: "Save this day" button on the day page keeps that day as a text file'
const invoke = vi.fn()
let navigate: (target: Record<string, string>) => Promise<void>

async function open() {
  document.body.innerHTML = html
  new Function('invoke', 'onPanelSlot', 'registerView', 'pickLocale', source)(
    invoke,
    (handler: typeof navigate) => {
      navigate = handler
    },
    () => {},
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
  invoke.mockReset().mockImplementation(async (command, input) => {
    if (command === 'panel.projects') {
      return {
        projects: [
          { key: 'project:digest', label: 'workday-digest-service' },
          { key: 'project:shopscout', label: 'workday-shopscout' }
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
          definition: { stages: [] }
        })),
        scopes:
          input.projectKey === 'project:digest' ? [{ scopeId: 'ws_wrk2_30', name: wrk230 }] : [],
        workstreams: { available: true },
        runs: { runs: [] }
      }
    }
    if (input.action === 'oneOff.preflight') {
      return { workspaceKind: 'git', activeRunId: null, warnings: [], pipelines: [] }
    }
    if (input.action === 'run.apply') {
      return { status: 'started', run: { runId: 'run-1' } }
    }
    if (input.view === 'run-detail') {
      return { run: { runId: 'run-1', pipelineName: 'Feature', status: 'running' }, stages: [] }
    }
    throw new Error('Unexpected panel call')
  })
})

it('keeps Feature across a project change and sends what I want with the run', async () => {
  await open()
  await navigate({
    slotId: 'workspace-run-pipeline',
    projectKey: 'project:shopscout',
    workspaceKey: 'worktree:shopscout::/workspaces/wrk6-30-save-picked-offers'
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

it.each([
  ['a host that sends no workspace', {}],
  [
    'a slot opened on one of its own resources',
    { resourceId: 'worktree:digest::/workspaces/week-page' }
  ]
])('offers no workspace to run on for %s', async (_, sent) => {
  await open()
  await navigate({
    slotId: 'workspace-run-pipeline',
    projectKey: 'project:digest',
    ...sent
  })
  const target = document.querySelector<HTMLSelectElement>('[aria-label="Run on"]')!
  expect([...target.options].map((option) => option.textContent)).toEqual([
    'Choose a workstream',
    wrk230
  ])
  expect(target.value).toBe('')
  expect(invoke.mock.calls.some(([, input]) => input?.action === 'oneOff.preflight')).toBe(false)
})

it.each([
  'This workstream has a workspace Pipelines can\'t read: "wrk2-30". It is probably in another project. Start one run per project with "Run pipeline…" on a new workspace in each project.',
  'This workstream has a workspace Quirky wouldn\'t let Pipelines read for this run: "wrk2-32-copy-a-day-s-summary-as", so nothing was started. If it is in another project, start one run per project with "Run pipeline…" on a new workspace in each project.'
])('says why a workstream start failed instead of asking for a refresh: %s', async (reason) => {
  const implementation = invoke.getMockImplementation()!
  invoke.mockImplementation(async (command, input) => {
    if (input?.action === 'run.apply') {
      throw new Error(reason)
    }
    return implementation(command, input)
  })
  await open()
  button('Feature (r1)').click()
  const target = document.querySelector<HTMLSelectElement>('[aria-label="Run on"]')!
  target.value = 'ws_wrk2_30'
  target.dispatchEvent(new Event('change'))
  button('Run pipeline').click()
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe(reason))
})

it('says plainly when the chosen workstream has no agent to run the pipeline', async () => {
  const implementation = invoke.getMockImplementation()!
  invoke.mockImplementation(async (command, input) => {
    if (input?.action === 'run.apply') {
      throw new Error('scope_no_coordinator')
    }
    return implementation(command, input)
  })
  await open()
  button('Feature (r1)').click()
  const target = document.querySelector<HTMLSelectElement>('[aria-label="Run on"]')!
  target.value = 'ws_wrk2_30'
  target.dispatchEvent(new Event('change'))
  button('Run pipeline').click()
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      'No agent is running this workstream, so nobody would work on the pipeline. Open it in Workstreams, press Restart agent, then press Run pipeline again. If you just created it, wait a moment and try again.'
    )
  )
})
