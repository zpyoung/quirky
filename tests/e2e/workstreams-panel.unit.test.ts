// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'

const read = (name: string) => readFileSync(`plugins/workstreams/src/ui/${name}`, 'utf8')

const decision: {
  id: string
  question: string
  state: string
  options: { id: string; label: string }[]
  answerOptionId: string | null
  answerText: string | null
  requestedAt: number
  closeRequest?: { run?: { state: string; reason: string | null } }
} = {
  id: 'dec_1',
  question: 'Ship it?',
  state: 'waiting-on-you',
  options: [
    { id: 'approve', label: 'Approve it' },
    { id: 'reject', label: 'Reject it' }
  ],
  answerOptionId: null,
  answerText: null,
  requestedAt: 0
}

function workstream(liaison: { liaisonEnabled: boolean; liaisonSessionId: string | null }) {
  return {
    id: 'ws_1',
    name: 'Stream',
    status: 'active',
    revision: 1,
    lifecycleEpoch: 1,
    goal: '',
    todos: [],
    rules: [],
    members: [],
    sessions: [],
    activity: [],
    decisions: [decision],
    updatedAt: 0,
    ...liaison
  }
}

/** Runs the real panel script in the test document, as the packed bundle does. */
function openPanel(invoke: (command: string, input: unknown) => unknown): void {
  const source = [
    'progress-locales.js',
    'linked-resource-locales.js',
    'locales.js',
    'linked-resources.js',
    'workstreams.js'
  ]
    .map(read)
    .join('\n')
    .replace(/^import [^']*'[^']*'\n/gm, '')
    .replace(/^export /gm, '')
  document.body.innerHTML = read('workstreams.html')
  const ignore = () => {}
  new Function('invoke', 'onPanelShown', 'onPanelSlot', 'registerView', source)(
    invoke,
    ignore,
    ignore,
    ignore
  )
}

const button = (label: string) =>
  [...document.querySelectorAll('button')].find((node) => node.textContent === label)

it.each([
  { liaisonEnabled: true, liaisonSessionId: null, label: 'Liaison disabled', sends: true },
  { liaisonEnabled: false, liaisonSessionId: 'live', label: 'Liaison enabled', sends: false }
])(
  'reads and toggles the liaison from its session: $label',
  async ({ label, sends, ...liaison }) => {
    const invoke = vi.fn(async (command: string) =>
      command === 'panel.projects'
        ? { projects: [{ key: 'project:a', label: 'A' }] }
        : command === 'panel.read'
          ? { active: [workstream(liaison)], archived: [] }
          : { ok: true }
    )
    openPanel(invoke)
    await vi.waitFor(() => expect(button(label)).toBeDefined())

    button(label)!.click()

    expect(invoke).toHaveBeenCalledWith('panel.action', {
      projectKey: 'project:a',
      action: 'liaison.toggle',
      payload: { workstreamId: 'ws_1', enabled: sends }
    })
  }
)

it('says a late answer was not used and shows the saved one', async () => {
  const ws = workstream({ liaisonEnabled: false, liaisonSessionId: null })
  openPanel(async (command) => {
    if (command === 'panel.projects') {
      return { projects: [{ key: 'project:a', label: 'A' }] }
    }
    if (command === 'panel.read') {
      return { active: [ws], archived: [] }
    }
    ws.decisions = [{ ...decision, state: 'settled', answerOptionId: 'reject' }]
    return { ok: false, code: 'already_settled', reason: 'Decision was already settled.' }
  })
  await vi.waitFor(() => expect(button('Liaison disabled')).toBeDefined())
  document.querySelector<HTMLButtonElement>('[data-tab="decisions"]')!.click()
  await vi.waitFor(() => expect(button('Approve')).toBeDefined())

  button('Approve')!.click()

  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      'Your click was not used. Saved answer: Reject it'
    )
  )
  expect(document.body.textContent).toContain('Settled by owner: Reject it')
})

it('sends a close request to Needs you and says why an approved one closed nothing', async () => {
  const ws = workstream({ liaisonEnabled: false, liaisonSessionId: null })
  const request = { ...decision, question: 'Close workstream "Stream"?\n\nNo checkouts.' }
  ws.decisions = [
    { ...request, closeRequest: {} },
    {
      ...request,
      id: 'dec_2',
      state: 'settled',
      closeRequest: { run: { state: 'not_closed', reason: '"api" has uncommitted changes.' } }
    }
  ]
  openPanel(async (command) =>
    command === 'panel.projects'
      ? { projects: [{ key: 'project:a', label: 'A' }] }
      : { active: [ws], archived: [] }
  )
  await vi.waitFor(() => expect(button('Liaison disabled')).toBeDefined())
  expect(document.body.textContent).toContain('Close workstream "Stream"?')
  expect(document.body.textContent).not.toContain('No checkouts.')
  document.querySelector<HTMLButtonElement>('[data-tab="decisions"]')!.click()

  await vi.waitFor(() => expect(document.body.textContent).toContain('Answer this in Needs you.'))
  expect(button('Approve')).toBeUndefined()
  expect(document.body.textContent).toContain('Nothing was closed. "api" has uncommitted changes.')
})
