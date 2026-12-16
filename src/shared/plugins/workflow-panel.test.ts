// @vitest-environment happy-dom

import { createElement } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { WorkflowSnapshot } from '../rpc-contract/agent-session-workflow-params'
import type { ChatView } from './chat-workflow'
import { PANEL_ACTION_REQUEST_TYPE, PANEL_PUSH_TYPE } from './plugin-panel-session-wire'
import { panelGroups, parseWorkflowPanelRequest, workflowPanelPush } from './workflow-panel'
import { WorkflowPanelFrame } from './workflow-panel-frame'
import { createWorkflowDraftQueue } from './workflow-draft-queue'

const blocks: ChatView['blocks'] = [
  {
    id: 'card',
    fields: [
      { id: 'choice', label: 'Pick', kind: 'single', choices: [{ id: 'yes', label: 'Yes' }] }
    ],
    actions: [{ id: 'send', label: 'Send' }]
  }
]
const snapshot: Extract<WorkflowSnapshot, { suspended: false }> = {
  suspended: false,
  active: true,
  paused: false,
  draft: {},
  revision: 1,
  instanceId: 'chat-a',
  route: {
    pluginKey: 'lab.check',
    generation: 'a',
    revision: 'code-a',
    workflow: {
      id: 'check',
      slashCommand: 'check',
      title: 'Check',
      handler: 'check.turn',
      schemaVersion: 1,
      surfaces: ['composer', 'transcript'],
      tools: [{ id: 'next', description: 'Next', input: 'none' }]
    }
  },
  view: { version: 1, title: 'Check', stepId: 'question', blocks },
  panel: { html: '<main>Panel</main>' }
}
const request = (action: string, params: unknown, requestId = action) => ({
  type: PANEL_ACTION_REQUEST_TYPE,
  requestId,
  action,
  params
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('keeps native preview content and privileged controls outside the panel and scopes draft data', () => {
  const trusted: ChatView['blocks'] = [
    { id: 'preview', html: '<script>parent.postMessage(1)</script>' },
    {
      id: 'pick',
      fields: [
        {
          id: 'mock',
          label: 'Mock',
          kind: 'single',
          choices: [{ id: 'one', label: 'One', preview: '<iframe></iframe>' }]
        }
      ]
    },
    { id: 'document', artifact: { id: 'spec', format: 'markdown' } },
    { id: 'diagram', body: '```mermaid\ngraph TD\n```' },
    { id: 'sign', actions: [{ id: 'sign', label: 'Approve', confirm: 'authorize' }] },
    { id: 'launch', actions: [{ id: 'go', label: 'Go', confirm: 'launch' }] }
  ]
  expect(panelGroups([...blocks, ...trusted, { id: 'tail' }])).toEqual([
    { panel: true, blocks },
    { panel: false, blocks: trusted },
    { panel: true, blocks: [{ id: 'tail' }] }
  ])
  const push = workflowPanelPush(
    'active',
    'transcript',
    blocks,
    undefined,
    { choice: 'yes', secret: 'hidden' },
    false
  )
  expect(push.pushes[0]?.value.values).toEqual({ choice: 'yes' })
  for (const data of [
    request('workflow.act', { token: 'active', id: 'go' }),
    request('workflow.act', { token: 'active', id: 'sign' })
  ]) {
    expect(parseWorkflowPanelRequest(data, 'active', trusted)).toBeNull()
  }
})

it('rejects stale, cross-group, malformed, privileged and general panel calls', () => {
  const token = 'active'
  for (const data of [
    request('workflow.act', { token: 'stale', id: 'send' }),
    request('workflow.act', { token, id: 'another' }),
    request('workflow.act', { token, id: 'send', confirmed: true }),
    request('commands.invoke', { id: 'check.turn' }),
    request('workflow.update', { token, id: 'other', value: 'yes' }),
    request('workflow.update', { token, id: 'choice', value: 'no' }),
    request('workflow.update', { token, id: 'choice', value: ['yes'] }),
    request('workflow.resize', { token, height: Infinity })
  ]) {
    expect(parseWorkflowPanelRequest(data, token, blocks)).toBeNull()
  }
})

it('flushes the latest edits in order before a submit, without merging native fields into a panel write', async () => {
  const queue = createWorkflowDraftQueue()
  const first = Promise.withResolvers<boolean>()
  const panel = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(true)
  const native = vi.fn().mockResolvedValue(true)
  queue.enqueue({ name: 'a' }, true, panel)
  queue.enqueue({ name: 'an' }, true, panel)
  queue.enqueue({ name: 'anna' }, true, panel)
  queue.enqueue({ choice: 'yes' }, true, panel)
  queue.enqueue({ name: 'anna', choice: 'yes', pin: '10,20' }, false, native)
  queue.enqueue({ comment: 'Check position' }, true, panel)
  const submit = queue.flush()
  expect(panel).toHaveBeenCalledTimes(1)
  expect(native).not.toHaveBeenCalled()
  first.resolve(true)
  await expect(submit).resolves.toBe(true)
  expect(panel.mock.calls).toEqual([
    [{ name: 'a' }],
    [{ name: 'anna', choice: 'yes' }],
    [{ comment: 'Check position' }]
  ])
  expect(native).toHaveBeenCalledExactlyOnceWith({ name: 'anna', choice: 'yes', pin: '10,20' })
  expect(native.mock.invocationCallOrder[0]).toBeLessThan(panel.mock.invocationCallOrder[2]!)
})

it('blocks submission on a failed save and retains all edited fields on retry', async () => {
  const queue = createWorkflowDraftQueue()
  const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
  queue.enqueue({ name: 'a', choice: 'yes' }, true, save)
  queue.enqueue({ name: 'ab' }, true, save)
  await expect(queue.flush()).resolves.toBe(false)
  await expect(queue.flush()).resolves.toBe(true)
  expect(save).toHaveBeenLastCalledWith({ name: 'ab', choice: 'yes' })
})

function mountPanel() {
  const onAct = vi.fn()
  const onUpdate = vi.fn()
  const node = (current: typeof snapshot) =>
    createElement(WorkflowPanelFrame, {
      snapshot: current,
      blocks,
      values: { choice: 'yes' },
      surface: 'transcript',
      busy: false,
      language: 'en',
      theme: { colorScheme: 'light', tokens: '' },
      onAct,
      onUpdate,
      fallback: 'Native card'
    })
  const view = render(node(snapshot))
  return {
    ...view,
    onAct,
    onUpdate,
    replace: (current: typeof snapshot) => view.rerender(node(current))
  }
}

it('accepts only the mounted opaque window, rejects replays, and disconnects it on a code-only reload', () => {
  const view = mountPanel()
  const frame = view.container.querySelector('iframe')!
  const source = frame.contentWindow!
  const sent = vi.spyOn(source, 'postMessage').mockImplementation(() => {})
  function send(data: unknown, from = source, origin = 'null') {
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { source: from, origin, data }))
    })
  }
  act(() => {
    frame.dispatchEvent(new Event('load'))
  })
  send(request('workflow.ready', {}))
  const push = sent.mock.calls.find(([data]) => data.type === PANEL_PUSH_TYPE)?.[0]
  expect(push?.pushes[0].value.values).toEqual({ choice: 'yes' })
  const { token } = push.pushes[0].value
  send(request('workflow.resize', { token, height: 200 }))
  const action = request('workflow.act', { token, id: 'send' })
  send(action, window)
  send(action, source, 'https://unrelated.example')
  expect(view.onAct).not.toHaveBeenCalled()
  send(request('workflow.update', { token, id: 'choice', value: 'yes' }))
  expect(view.onUpdate).toHaveBeenCalledWith('choice', 'yes')
  send(action)
  send(action)
  expect(view.onAct).toHaveBeenCalledExactlyOnceWith('send')
  view.replace({ ...snapshot, route: { ...snapshot.route, revision: 'code-b' } })
  expect(view.container.querySelector('iframe')).not.toBe(frame)
  send(request('workflow.act', { token, id: 'send' }, 'late'))
  expect(view.onAct).toHaveBeenCalledTimes(1)
})

it('falls back on missing or silent documents and retries after a reload', () => {
  vi.useFakeTimers()
  const view = mountPanel()
  act(() => {
    vi.advanceTimersByTime(6000)
  })
  expect(view.container.textContent).toBe('Native card')
  view.replace({ ...snapshot, route: { ...snapshot.route, generation: 'b' } })
  expect(view.container.querySelector('iframe')?.getAttribute('sandbox')).toBe('allow-scripts')
  for (const state of [
    { panel: undefined },
    { paused: true },
    { active: false },
    { pendingOperation: 'pending' }
  ]) {
    view.replace({ ...snapshot, ...state })
    expect(view.container.textContent).toBe('Native card')
  }
})
