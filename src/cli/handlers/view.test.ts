import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY } from '../../shared/agent-session-runtime-capabilities'
import {
  AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY,
  AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY
} from '../../shared/agent-session-view-reply-capabilities'
import { PLUGIN_RESOURCE_VIEWS_CAPABILITY } from '../../shared/host-runtime-capabilities'
import {
  VIEW_DEFINITION_EXAMPLE,
  VIEW_PRODUCER_EXAMPLES
} from '../../shared/view-spec/view-producer-examples'
import { INTERACTIVE_VIEW_EXAMPLES } from '../../shared/view-spec/view-spec-catalog-interaction'
import { QUIRKY_AGENT_SESSION_ID_ENV } from '../../shared/agent-session-caller-env'
import { validateViewSpec } from '../../shared/view-spec/view-spec-validation'
import type { HandlerContext } from '../dispatch'
import type { RuntimeClient } from '../runtime-client'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime-client'
import { VIEW_HANDLERS } from './view'

const SESSION = 'session-alpha'
const SPEC = { title: 'Plan', root: { type: 'markdown', props: { text: 'hello' } } }

function hostFailure(code: string): RuntimeRpcFailureError {
  return new RuntimeRpcFailureError({ id: 'r', ok: false, error: { code, message: 'refused' } })
}

describe('quirky view CLI handlers', () => {
  const callMock = vi.fn()
  let dir: string
  let logs: string[]
  let previousSession: string | undefined

  function ctx(flags: Record<string, string | boolean>, json = false): HandlerContext {
    return {
      flags: new Map(Object.entries(flags)),
      client: { call: callMock } as unknown as RuntimeClient,
      cwd: dir,
      json
    }
  }

  function viewCalls() {
    return callMock.mock.calls.filter(([method]) => String(method).startsWith('agentSession.view.'))
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'quirky-view-cli-'))
    logs = []
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      logs.push(String(line))
    })
    previousSession = process.env[QUIRKY_AGENT_SESSION_ID_ENV]
    process.env[QUIRKY_AGENT_SESSION_ID_ENV] = SESSION
    callMock.mockReset()
    callMock.mockImplementation(async (method: string) => {
      if (method === 'status.get') {
        return { result: { capabilities: [AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY] } }
      }
      return { id: 'r', ok: true, result: { viewId: 'view-1', version: 1 }, _meta: {} }
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
    if (previousSession === undefined) {
      delete process.env[QUIRKY_AGENT_SESSION_ID_ENV]
    } else {
      process.env[QUIRKY_AGENT_SESSION_ID_ENV] = previousSession
    }
  })

  it('refuses to run outside a chat before reading anything or calling the host', async () => {
    delete process.env[QUIRKY_AGENT_SESSION_ID_ENV]

    await expect(VIEW_HANDLERS['view open'](ctx({ mermaid: '/dev/null' }))).rejects.toThrow(
      'quirky view runs inside a Quirky chat'
    )
    expect(callMock).not.toHaveBeenCalled()
  })

  it('prints validation errors and calls nothing for an invalid spec', async () => {
    await expect(
      VIEW_HANDLERS['view open'](ctx({ spec: '{"title":"x","root":{"type":"nope"}}' }))
    ).rejects.toThrow(/unknown type 'nope'/)
    expect(callMock).not.toHaveBeenCalled()
  })

  it('opens an inline spec and prints the new view', async () => {
    await VIEW_HANDLERS['view open'](ctx({ spec: JSON.stringify(SPEC), placement: 'pane' }))

    const [method, params] = viewCalls()[0] ?? []
    expect(method).toBe('agentSession.view.open')
    expect(params).toMatchObject({
      envelope: { sessionId: SESSION },
      spec: SPEC,
      placement: 'pane'
    })
    expect(logs).toEqual(['Opened view view-1 (v1)'])
  })

  it('reads --spec @file', async () => {
    writeFileSync(join(dir, 'view.json'), JSON.stringify(SPEC))

    await VIEW_HANDLERS['view open'](ctx({ spec: '@view.json' }))

    expect(viewCalls()[0]?.[1]).toMatchObject({ spec: SPEC })
  })

  it('wraps --mermaid as a diagram node titled by the file', async () => {
    writeFileSync(join(dir, 'flow.mmd'), 'flowchart LR\n  a --> b')

    await VIEW_HANDLERS['view open'](ctx({ mermaid: 'flow.mmd' }))

    expect(viewCalls()[0]?.[1]).toMatchObject({
      spec: {
        title: 'flow',
        root: { type: 'diagram', props: { source: 'flowchart LR\n  a --> b' } }
      }
    })
  })

  it('wraps --html as an html node and passes --title along', async () => {
    writeFileSync(join(dir, 'page.html'), '<b>hi</b>')

    await VIEW_HANDLERS['view open'](ctx({ html: 'page.html', title: 'Report' }))

    expect(viewCalls()[0]?.[1]).toMatchObject({
      title: 'Report',
      spec: {
        title: 'Report',
        root: { type: 'html', props: { html: '<b>hi</b>', interactive: true } }
      }
    })
  })

  it('wants exactly one of --spec, --html and --mermaid', async () => {
    await expect(VIEW_HANDLERS['view open'](ctx({}))).rejects.toThrow(/exactly one/)
    await expect(
      VIEW_HANDLERS['view open'](ctx({ spec: JSON.stringify(SPEC), html: 'a.html' }))
    ).rejects.toThrow(/exactly one/)
    expect(callMock).not.toHaveBeenCalled()
  })

  it('prints the whole response with --json', async () => {
    await VIEW_HANDLERS['view open'](ctx({ spec: JSON.stringify(SPEC) }, true))

    expect(JSON.parse(logs[0] ?? '')).toMatchObject({
      ok: true,
      result: { viewId: 'view-1', version: 1 }
    })
  })

  it('patches from a file whose ops are checked before sending', async () => {
    writeFileSync(join(dir, 'bad.json'), '{"ops":[{"op":"move","path":"/title"}]}')
    writeFileSync(join(dir, 'ok.json'), '{"ops":[{"op":"replace","path":"/title","value":"Done"}]}')
    callMock.mockImplementation(async (method: string) =>
      method === 'status.get'
        ? { result: { capabilities: [AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY] } }
        : { id: 'r', ok: true, result: { version: 4 }, _meta: {} }
    )

    await expect(
      VIEW_HANDLERS['view patch'](ctx({ id: 'view-1', patch: '@bad.json' }))
    ).rejects.toThrow(/invalid/)
    expect(viewCalls()).toEqual([])

    await VIEW_HANDLERS['view patch'](ctx({ id: 'view-1', patch: '@ok.json' }))

    expect(viewCalls()[0]?.[1]).toMatchObject({
      viewId: 'view-1',
      patch: { ops: [{ op: 'replace', path: '/title', value: 'Done' }] }
    })
    expect(logs).toEqual(['Patched view view-1 (v4)'])
  })

  it('sends get without an envelope and close with one', async () => {
    callMock.mockImplementation(async (method: string) =>
      method === 'status.get'
        ? { result: { capabilities: [AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY] } }
        : {
            id: 'r',
            ok: true,
            result: method.endsWith('get')
              ? { spec: SPEC, version: 2, closed: true }
              : { ok: true },
            _meta: {}
          }
    )

    await VIEW_HANDLERS['view get'](ctx({ id: 'view-1' }))
    await VIEW_HANDLERS['view close'](ctx({ id: 'view-1' }))

    expect(viewCalls()[0]).toEqual([
      'agentSession.view.get',
      { sessionId: SESSION, viewId: 'view-1' }
    ])
    expect(viewCalls()[1]?.[1]).toMatchObject({
      envelope: { sessionId: SESSION },
      viewId: 'view-1'
    })
    expect(logs[0]).toContain('View view-1 (v2, closed)')
    expect(logs[1]).toBe('Closed view view-1')
  })

  it('says the host is too old when it lacks the capability or the method', async () => {
    callMock.mockImplementation(async () => ({ result: { capabilities: [] } }))
    await expect(VIEW_HANDLERS['view open'](ctx({ spec: JSON.stringify(SPEC) }))).rejects.toThrow(
      "This Quirky host doesn't support quirky view yet."
    )
    expect(viewCalls()).toEqual([])

    callMock.mockImplementation(async (method: string) => {
      if (method === 'status.get') {
        return { result: { capabilities: [AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY] } }
      }
      throw new RuntimeClientError('method_not_found', 'Unknown method')
    })
    await expect(VIEW_HANDLERS['view open'](ctx({ spec: JSON.stringify(SPEC) }))).rejects.toThrow(
      "This Quirky host doesn't support quirky view yet."
    )
  })

  describe('the guide', () => {
    it('prints one example a producer can pipe to a file, outside a chat and with no host', async () => {
      delete process.env[QUIRKY_AGENT_SESSION_ID_ENV]

      await VIEW_HANDLERS['view guide'](ctx({ example: 'comparison' }))
      // agent shells default to JSON output, and the file must hold the spec there too
      await VIEW_HANDLERS['view guide'](ctx({ example: 'form' }, true))
      await VIEW_HANDLERS['view guide'](ctx({ example: 'definition' }))

      expect(JSON.parse(logs[0] ?? '')).toEqual(VIEW_PRODUCER_EXAMPLES.comparison.spec)
      expect(JSON.parse(logs[1] ?? '')).toEqual(VIEW_PRODUCER_EXAMPLES.form.spec)
      expect(JSON.parse(logs[2] ?? '')).toEqual(VIEW_DEFINITION_EXAMPLE.definition)
      expect(callMock).not.toHaveBeenCalled()
    })

    it.each(['nope', 'toString'])(
      'refuses the unknown example %s by naming the known ones',
      async (name) => {
        await expect(VIEW_HANDLERS['view guide'](ctx({ example: name }))).rejects.toMatchObject({
          code: 'invalid_argument',
          message: expect.stringContaining('comparison, choice, form')
        })
      }
    )

    it.each([
      ['none', [], 'takes no --expected-version'],
      [
        'publish',
        [AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY],
        'takes no answer from a card'
      ],
      [
        'reply',
        [
          AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY,
          AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY
        ],
        'arrives as an ordinary user message'
      ]
    ])('teaches what a host with %s support takes', async (support, extra, words) => {
      callMock.mockImplementation(async () => ({
        result: { capabilities: [AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY, ...extra] }
      }))

      await VIEW_HANDLERS['view guide'](ctx({}, true))

      const printed = JSON.parse(logs[0] ?? '')
      expect(printed.support).toBe(support)
      expect(printed.guide).toContain(words)
      expect(printed.guide).toContain('never approves a tool')
      // a decision can't be closed without the version, and an older host refuses the flag
      expect(printed.guide.includes('view close --id <viewId> --expected-version')).toBe(
        support !== 'none'
      )
      expect(printed.guide).not.toContain('resource_view_preview')
    })

    it('names the tool for a view to keep only on a host that saves views', async () => {
      callMock.mockImplementation(async () => ({
        result: {
          capabilities: [
            AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY,
            PLUGIN_RESOURCE_VIEWS_CAPABILITY
          ]
        }
      }))

      await VIEW_HANDLERS['view guide'](ctx({}))

      expect(logs[0]).toContain('resource_view_preview')
      expect(logs[0]).toContain(VIEW_DEFINITION_EXAMPLE.text)
    })
  })

  describe('asking for a decision', () => {
    const DECISION = INTERACTIVE_VIEW_EXAMPLES.action
    const OLD_HOST = [AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY]
    const HOST = [...OLD_HOST, AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY]
    const OPERATION = '1800000000000-00000000000000000000000000000001'

    function answerWith(capabilities: string[], answer: () => unknown) {
      callMock.mockImplementation(async (method: string) =>
        method === 'status.get'
          ? { result: { capabilities } }
          : { id: 'r', ok: true, result: answer(), _meta: {} }
      )
    }

    it('sends an older host a read-only summary it accepts and says so', async () => {
      answerWith(OLD_HOST, () => ({ viewId: 'view-1', version: 1 }))

      await VIEW_HANDLERS['view open'](ctx({ spec: JSON.stringify(DECISION) }, true))

      const sent: unknown = Reflect.get(Object(viewCalls()[0]?.[1]), 'spec')
      expect(validateViewSpec(sent).ok).toBe(true)
      expect(JSON.stringify(sent)).toContain(DECISION.interaction?.text)
      expect(JSON.parse(logs[0] ?? '').result).toEqual({
        viewId: 'view-1',
        version: 1,
        readOnlySummary: true,
        nextSteps: [expect.stringContaining('also ask in your message')]
      })
    })

    it.each([
      ['view update', { id: 'view-1', spec: JSON.stringify(DECISION) }],
      ['view close', { id: 'view-1', 'expected-version': '1' }],
      ['view open', { spec: JSON.stringify(SPEC), 'operation-id': OPERATION }]
    ])('%s sends an older host nothing it would misread', async (command, flags) => {
      answerWith(OLD_HOST, () => ({ version: 2 }))

      await expect(VIEW_HANDLERS[command]?.(ctx(flags))).rejects.toMatchObject({
        code: 'incompatible_runtime',
        data: { reason: 'interactive_views_unsupported', effectsApplied: false }
      })
      expect(viewCalls()).toEqual([])
    })

    it('sends the version and operation id it was given and prints the id back', async () => {
      answerWith(HOST, () => ({ viewId: 'view-1', version: 5, replayed: true }))

      await VIEW_HANDLERS['view patch'](
        ctx(
          {
            id: 'view-1',
            patch: '[{"op":"replace","path":"/title","value":"Done"}]',
            'expected-version': '4',
            'operation-id': OPERATION
          },
          true
        )
      )

      expect(viewCalls()[0]?.[1]).toMatchObject({
        envelope: { clientOperationId: OPERATION },
        expectedVersion: 4
      })
      expect(JSON.parse(logs[0] ?? '').result).toMatchObject({
        version: 5,
        replayed: true,
        operationId: OPERATION
      })
    })

    it.each([
      ['a dropped connection', new RuntimeClientError('runtime_unavailable', 'closed'), true],
      ['an unclassified host error', hostFailure('runtime_error'), true],
      ['a refusal', hostFailure('stale-version'), false],
      [
        'a request that never left',
        new RuntimeClientError('runtime_unavailable', 'down', { requestSent: false }),
        false
      ]
    ])(
      'offers a safe retry after %s only when it may have been written',
      async (_name, error, retry) => {
        answerWith(HOST, () => {
          throw error
        })

        const failure: unknown = await VIEW_HANDLERS['view close'](ctx({ id: 'view-1' })).then(
          () => null,
          (caught: unknown) => caught
        )

        const operationId = viewCalls()[0]?.[1].envelope.clientOperationId
        if (retry) {
          expect(failure).toMatchObject({
            code: 'agent_session_operation_unknown',
            data: { operationId, retrySafe: true }
          })
        } else {
          expect(failure).toBe(error)
        }
      }
    )

    it('refuses an operation id quirky never printed', async () => {
      await expect(
        VIEW_HANDLERS['view close'](ctx({ id: 'view-1', 'operation-id': 'mine' }))
      ).rejects.toMatchObject({ code: 'invalid_argument' })
      expect(callMock).not.toHaveBeenCalled()
    })
  })
})
