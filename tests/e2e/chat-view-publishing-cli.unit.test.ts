// `quirky view` from its flags to the chat journal: the real CLI handlers call the real view methods
// on a real host. The agent always runs on the chat's owner, so its CLI writes there; the person may
// be reading on that machine or from a paired one.

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VIEW_HANDLERS } from '../../src/cli/handlers/view'
import {
  RuntimeClient,
  RuntimeClientError,
  RuntimeRpcFailureError
} from '../../src/cli/runtime-client'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../../src/main/ipc/desktop-renderer-runtime-capabilities'
import {
  attachParams,
  CALLER,
  hostTestState
} from '../../src/main/native-chat/agent-session-wire/structured-agent-session-host-test-harness'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_SESSION as SESSION
} from '../../src/main/native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { setStructuredAgentSessionHost } from '../../src/main/native-chat/agent-session-wire/structured-agent-session-registry'
import { mapRuntimeError } from '../../src/main/runtime/rpc/errors'
import { projectV1ItemHistory } from '../../src/main/runtime/rpc/methods/structured-agent-session-v1-items-capability'
import {
  callViewMethod,
  journaledViews
} from '../../src/main/runtime/rpc/methods/structured-agent-session-view-calls.test-fixture'
import { QUIRKY_AGENT_SESSION_ID_ENV } from '../../src/shared/agent-session-caller-env'
import { AGENT_SESSION_RUNTIME_CAPABILITIES } from '../../src/shared/agent-session-runtime-capabilities'
import { remoteRuntimeClientCapabilities } from '../../src/shared/remote-runtime-client-capabilities'
import { AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY } from '../../src/shared/agent-session-view-reply-capabilities'
import {
  CHOICE_REVISION,
  VIEW_PRODUCER_EXAMPLES
} from '../../src/shared/view-spec/view-producer-examples'
import { INTERACTIVE_VIEW_EXAMPLES } from '../../src/shared/view-spec/view-spec-catalog-interaction'

const DECISION = INTERACTIVE_VIEW_EXAMPLES.action
const META = { runtimeId: 'runtime-1' }

let printed: string[] = []

beforeEach(() => {
  printed = []
  setStructuredAgentSessionHost(hostTestState().host)
  vi.stubEnv(QUIRKY_AGENT_SESSION_ID_ENV, SESSION)
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    printed.push(String(line))
  })
})

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function hostClient(options: { loseReply?: boolean; takesAnswers?: boolean } = {}): RuntimeClient {
  const client = new RuntimeClient(hostTestState().root, 60_000, null, null)
  vi.spyOn(client, 'call').mockImplementation(async (name, params) => {
    if (name === 'status.get') {
      const result = {
        capabilities: AGENT_SESSION_RUNTIME_CAPABILITIES.filter(
          (capability) =>
            options.takesAnswers !== false ||
            capability !== AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY
        )
      }
      return { id: 'status', ok: true, result, _meta: META }
    }
    let result: unknown
    try {
      result = await callViewMethod(name, params)
    } catch (error) {
      throw new RuntimeRpcFailureError(mapRuntimeError('reply', META, error))
    }
    if (options.loseReply) {
      throw new RuntimeClientError('runtime_unavailable', 'The connection closed.')
    }
    return { id: 'reply', ok: true, result, _meta: META }
  })
  return client
}

/** Runs one command with `--json` and returns the result it printed. */
async function quirkyView(
  verb: string,
  flags: Record<string, string>,
  client = hostClient()
): Promise<Record<string, unknown>> {
  const handler = VIEW_HANDLERS[`view ${verb}`]
  if (!handler) {
    throw new Error(`no command view ${verb}`)
  }
  await handler({
    flags: new Map(Object.entries(flags)),
    client,
    cwd: hostTestState().root,
    json: true
  })
  const reply: unknown = JSON.parse(printed.pop() ?? 'null')
  if (typeof reply !== 'object' || reply === null || !('result' in reply)) {
    throw new Error('the command printed no result')
  }
  return Object(reply.result)
}

async function commandFailure(promise: Promise<unknown>): Promise<RuntimeClientError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  )
  if (!(error instanceof RuntimeClientError)) {
    throw new Error(`expected the command to fail, got ${String(error)}`)
  }
  return error
}

async function openChat(workspaceKind: 'git-worktree' | 'folder'): Promise<void> {
  const attached = await hostTestState().host.attach(
    CALLER,
    attachParams({ location: { ...HOST_TEST_LOCATION, workspaceKind } })
  )
  expect(attached).toMatchObject({ ok: true })
}

const retitle = (value: string) =>
  JSON.stringify({ ops: [{ op: 'replace', path: '/title', value }] })

describe.each([
  {
    chat: 'a Git worktree read on this machine',
    workspaceKind: 'git-worktree',
    clientCapabilities: DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES,
    drawsControls: true
  },
  {
    chat: 'a plain folder read from a paired machine',
    workspaceKind: 'folder',
    clientCapabilities: remoteRuntimeClientCapabilities(),
    drawsControls: false
  },
  {
    chat: 'a Git worktree read from a paired machine',
    workspaceKind: 'git-worktree',
    clientCapabilities: remoteRuntimeClientCapabilities(),
    drawsControls: false
  }
] as const)('a decision card in $chat', ({ workspaceKind, clientCapabilities, drawsControls }) => {
  /** The view rows the person's client is sent. */
  async function shownViews() {
    const history = await hostTestState().host.history({ sessionId: SESSION, direction: 'tail' })
    return projectV1ItemHistory({ clientKind: 'runtime', clientCapabilities }, history)
      .page.items.flatMap((item) => (item.body.kind === 'visual' ? [item.body] : []))
      .map(({ version, closed, spec, interaction }) => ({
        version,
        closed,
        spec: JSON.parse(spec.head),
        interaction
      }))
  }

  it('opens, reads back, updates, patches and closes as one row', async () => {
    await openChat(workspaceKind)
    const file = join(hostTestState().root, 'specs')
    await mkdir(file)
    await writeFile(join(file, 'decision.json'), JSON.stringify(DECISION))

    const opened = await quirkyView('open', { spec: '@specs/decision.json' })
    const id = String(opened.viewId)
    const read = await quirkyView('get', { id })
    const updated = await quirkyView('update', {
      id,
      spec: JSON.stringify({ ...DECISION, title: 'Updated' }),
      'expected-version': String(read.version)
    })
    const stale = await commandFailure(
      quirkyView('patch', { id, patch: retitle('Stale'), 'expected-version': '1' })
    )
    const patched = await quirkyView('patch', {
      id,
      patch: retitle('Patched'),
      'expected-version': '2'
    })

    expect(opened).toMatchObject({
      version: 1,
      interaction: { status: 'available', answerable: true },
      operationId: expect.stringMatching(/^\d{13}-[0-9a-f]{32}$/)
    })
    expect(opened).not.toHaveProperty('nextSteps')
    expect(read).toMatchObject({ version: 1, spec: DECISION })
    expect(updated).toMatchObject({ viewId: id, version: 2 })
    expect(stale).toMatchObject({ code: 'stale-version', data: { viewId: id, version: 2 } })
    expect(patched).toMatchObject({ viewId: id, version: 3 })
    const [shown, ...others] = await shownViews()
    expect(others).toEqual([])
    expect(shown).toMatchObject({ version: 3, spec: { title: 'Patched' } })
    expect(shown?.interaction).toMatchObject({ text: DECISION.interaction?.text })
    const spec = JSON.stringify(shown?.spec)
    expect(spec.includes(DECISION.interaction?.text ?? '')).toBe(!drawsControls)
    expect(spec.includes('"button"')).toBe(drawsControls)

    expect(await quirkyView('close', { id, 'expected-version': '3' })).toMatchObject({
      version: 4,
      closed: true,
      interaction: { status: 'closed' }
    })
    expect(await shownViews()).toEqual([expect.objectContaining({ version: 4, closed: true })])
  })

  it('retries an open whose reply was lost without a second card', async () => {
    await openChat(workspaceKind)
    const flags = { spec: JSON.stringify(DECISION), placement: 'pane' }

    const lost = await commandFailure(quirkyView('open', flags, hostClient({ loseReply: true })))
    const [card] = await journaledViews(hostTestState().host)
    const operationId = String(Object(lost.data).operationId)
    const retried = await quirkyView('open', { ...flags, 'operation-id': operationId })

    expect(lost).toMatchObject({
      code: 'agent_session_operation_unknown',
      data: { retrySafe: true, nextSteps: [expect.stringContaining(operationId)] }
    })
    expect(retried).toMatchObject({
      viewId: card?.viewId,
      version: 1,
      replayed: true,
      operationId
    })
    expect(await shownViews()).toHaveLength(1)
  })

  it.each(Object.entries(VIEW_PRODUCER_EXAMPLES))(
    'opens the %s example straight from the guide',
    async (name, { spec }) => {
      await openChat(workspaceKind)
      await VIEW_HANDLERS['view guide']?.({
        flags: new Map([['example', name]]),
        client: hostClient(),
        cwd: hostTestState().root,
        json: false
      })
      await writeFile(join(hostTestState().root, 'view.json'), printed.pop() ?? '')

      const opened = await quirkyView('open', { spec: '@view.json' })

      expect(await quirkyView('get', { id: String(opened.viewId) })).toMatchObject({ spec })
      const [shown] = await shownViews()
      const drawn = JSON.stringify(shown?.spec)
      // a person who cannot press the buttons still reads the question
      const text = 'interaction' in spec ? spec.interaction?.text : undefined
      expect(drawn.includes('"button"')).toBe(text !== undefined && drawsControls)
      if (text !== undefined && !drawsControls) {
        expect(drawn).toContain(text)
      }
    }
  )

  it('applies the guide’s patch to the choice only from the version it was read at', async () => {
    await openChat(workspaceKind)
    const { spec } = VIEW_PRODUCER_EXAMPLES.choice
    const id = String((await quirkyView('open', { spec: JSON.stringify(spec) })).viewId)
    const patch = JSON.stringify(CHOICE_REVISION)

    expect(await quirkyView('patch', { id, patch, 'expected-version': '1' })).toMatchObject({
      version: 2
    })
    expect(
      await commandFailure(quirkyView('patch', { id, patch, 'expected-version': '1' }))
    ).toMatchObject({ code: 'stale-version', data: { version: 2 } })
  })

  it('says to ask in text while the host takes no answers, and still shows the card', async () => {
    await openChat(workspaceKind)

    const opened = await quirkyView(
      'open',
      { spec: JSON.stringify(DECISION) },
      hostClient({ takesAnswers: false })
    )

    expect(opened).toMatchObject({
      version: 1,
      nextSteps: [expect.stringContaining('also ask in your message')]
    })
    expect(await shownViews()).toHaveLength(1)
  })
})
