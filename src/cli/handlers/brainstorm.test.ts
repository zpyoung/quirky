import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../runtime-client', () => ({
  RuntimeClientError: class RuntimeClientError extends Error {
    readonly code: string
    readonly data?: unknown
    constructor(code: string, message: string, data?: unknown) {
      super(message)
      this.code = code
      this.data = data
    }
  }
}))

import { AGENT_SESSION_BRAINSTORM_CAPABILITY } from '../../shared/agent-session-brainstorm/brainstorm-capability'
import { QUIRKY_AGENT_SESSION_ID_ENV } from '../../shared/agent-session-caller-env'
import type { HandlerContext } from '../dispatch'
import type { RuntimeClient } from '../runtime-client'
import { BRAINSTORM_HANDLERS } from './brainstorm'

const SESSION = 'session-alpha'
const SCRATCH_ENV = 'QUIRKY_CHAT_SCRATCH_DIR'
const DONE_STEP = { v: 1, kind: 'done', stage: 'hand-off', title: 'Done', message_md: 'All set.' }

describe('quirky brainstorm CLI handlers', () => {
  const callMock = vi.fn()
  let root: string
  let scratch: string
  let logs: string[]
  const previous: Record<string, string | undefined> = {}

  function ctx(flags: Record<string, string | boolean>, json = false): HandlerContext {
    return {
      flags: new Map(Object.entries(flags)),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers only call `call`; RuntimeClient is a class, so a structural double cannot satisfy it without the cast.
      client: { call: callMock } as unknown as RuntimeClient,
      cwd: scratch,
      json
    }
  }

  function brainstormCalls() {
    return callMock.mock.calls.filter(([method]) =>
      String(method).startsWith('agentSession.brainstorm.')
    )
  }

  function scratchFile(name: string, content: unknown): string {
    const path = join(scratch, name)
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
    return path
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'quirky-brainstorm-cli-'))
    scratch = join(root, 'scratch')
    mkdirSync(scratch)
    logs = []
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      logs.push(String(line))
    })
    for (const name of [QUIRKY_AGENT_SESSION_ID_ENV, SCRATCH_ENV]) {
      previous[name] = process.env[name]
    }
    process.env[QUIRKY_AGENT_SESSION_ID_ENV] = SESSION
    process.env[SCRATCH_ENV] = scratch
    callMock.mockReset()
    callMock.mockImplementation(async (method: string) => {
      if (method === 'status.get') {
        return { result: { capabilities: [AGENT_SESSION_BRAINSTORM_CAPABILITY] } }
      }
      return { id: 'r', ok: true, result: { stepId: '0001' }, _meta: {} }
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(root, { recursive: true, force: true })
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[name]
      } else {
        process.env[name] = value
      }
    }
  })

  it('refuses every command outside a chat before reading a file or calling the host', async () => {
    delete process.env[QUIRKY_AGENT_SESSION_ID_ENV]
    const file = scratchFile('step.json', DONE_STEP)

    for (const [command, flags] of [
      ['brainstorm step', { file }],
      ['brainstorm status', { text: 'Reading' }],
      ['brainstorm decide', { file }],
      ['brainstorm reply', { thread: 't1', text: 'ok' }],
      ['brainstorm mock', { file, version: '1', screens: file }],
      ['brainstorm spec', { file }]
    ] as const) {
      await expect(BRAINSTORM_HANDLERS[command](ctx(flags))).rejects.toThrow(
        'quirky brainstorm runs inside a Quirky chat'
      )
    }
    expect(callMock).not.toHaveBeenCalled()
  })

  it('refuses an invalid step with its error and field, and sends nothing', async () => {
    const file = scratchFile('step.json', { ...DONE_STEP, message_md: undefined })

    const refused = await BRAINSTORM_HANDLERS['brainstorm step'](ctx({ file })).catch(
      (error: unknown) => error
    )

    if (!(refused instanceof Error)) {
      throw new Error('expected the step to be refused')
    }
    expect(JSON.parse(refused.message)).toEqual({
      error: expect.stringContaining('message_md'),
      field: 'message_md'
    })
    expect(callMock).not.toHaveBeenCalled()
  })

  it('refuses a step file that is not JSON before any host call', async () => {
    const file = scratchFile('step.json', '{ nope')

    await expect(BRAINSTORM_HANDLERS['brainstorm step'](ctx({ file }))).rejects.toThrow(
      /not valid JSON/
    )
    expect(callMock).not.toHaveBeenCalled()
  })

  it('refuses a file outside the scratch folder before any host call', async () => {
    const outside = join(root, 'outside.json')
    writeFileSync(outside, JSON.stringify(DONE_STEP))
    const inside = scratchFile('inside.json', DONE_STEP)

    for (const [command, flags] of [
      ['brainstorm step', { file: outside }],
      ['brainstorm decide', { file: outside }],
      ['brainstorm spec', { file: '../outside.json' }],
      ['brainstorm mock', { file: inside, version: '1', screens: outside }],
      ['brainstorm mock', { file: inside, version: '1', screens: inside, changed: outside }]
    ] as const) {
      await expect(BRAINSTORM_HANDLERS[command](ctx(flags))).rejects.toThrow(
        /must be a file inside QUIRKY_CHAT_SCRATCH_DIR/
      )
    }
    expect(callMock).not.toHaveBeenCalled()
  })

  it('refuses a symlink that leads out of the scratch folder', async () => {
    const outside = join(root, 'secret.json')
    writeFileSync(outside, JSON.stringify(DONE_STEP))
    symlinkSync(outside, join(scratch, 'link.json'))

    await expect(
      BRAINSTORM_HANDLERS['brainstorm spec'](ctx({ file: 'link.json' }))
    ).rejects.toThrow(/must be a file inside QUIRKY_CHAT_SCRATCH_DIR/)
    expect(callMock).not.toHaveBeenCalled()
  })

  it('refuses when the chat has no scratch folder', async () => {
    delete process.env[SCRATCH_ENV]

    await expect(BRAINSTORM_HANDLERS['brainstorm spec'](ctx({ file: 'spec.md' }))).rejects.toThrow(
      /QUIRKY_CHAT_SCRATCH_DIR is not set/
    )
    expect(callMock).not.toHaveBeenCalled()
  })

  it('posts a valid step by its absolute path and prints the step id', async () => {
    scratchFile('step.json', DONE_STEP)

    await BRAINSTORM_HANDLERS['brainstorm step'](ctx({ file: 'step.json' }))

    const [method, params] = brainstormCalls()[0] ?? []
    expect(method).toBe('agentSession.brainstorm.step')
    expect(params).toMatchObject({
      envelope: { sessionId: SESSION, expectedRuntimeFence: 1 },
      file: join(scratch, 'step.json')
    })
    expect(logs).toEqual(['{"stepId":"0001"}'])
  })

  it('prints the full response envelope with --json', async () => {
    const file = scratchFile('step.json', DONE_STEP)

    await BRAINSTORM_HANDLERS['brainstorm step'](ctx({ file }, true))

    expect(JSON.parse(logs[0] ?? '')).toMatchObject({ ok: true, result: { stepId: '0001' } })
  })

  it('refuses a host that does not advertise brainstorm', async () => {
    callMock.mockImplementation(async () => ({ result: { capabilities: [] } }))
    const file = scratchFile('step.json', DONE_STEP)

    await expect(BRAINSTORM_HANDLERS['brainstorm step'](ctx({ file }))).rejects.toThrow(
      "doesn't support quirky brainstorm"
    )
    expect(brainstormCalls()).toEqual([])
  })

  it('sends status fields as typed values', async () => {
    await BRAINSTORM_HANDLERS['brainstorm status'](
      ctx({
        text: 'Checking 3 approaches',
        stage: 'approaches',
        progress: '2/3',
        interruptible: true,
        research: 'ran'
      })
    )

    const [method, params] = brainstormCalls()[0] ?? []
    expect(method).toBe('agentSession.brainstorm.status')
    expect(params).toMatchObject({
      envelope: { sessionId: SESSION },
      text: 'Checking 3 approaches',
      stage: 'approaches',
      progress: '2/3',
      interruptible: true,
      research: 'ran'
    })
    expect(params).not.toHaveProperty('clear')
  })

  it('sends --clear, and refuses a status call that says nothing or names a bad value', async () => {
    await BRAINSTORM_HANDLERS['brainstorm status'](ctx({ clear: true }))
    expect(brainstormCalls()[0]?.[1]).toMatchObject({ clear: true })

    callMock.mockClear()
    await expect(BRAINSTORM_HANDLERS['brainstorm status'](ctx({}))).rejects.toThrow(
      /at least one of/
    )
    await expect(
      BRAINSTORM_HANDLERS['brainstorm status'](ctx({ stage: 'brainstorming' }))
    ).rejects.toThrow(/--stage must be/)
    await expect(
      BRAINSTORM_HANDLERS['brainstorm status'](ctx({ research: 'maybe' }))
    ).rejects.toThrow(/--research must be ran, skipped/)
    expect(callMock).not.toHaveBeenCalled()
  })

  it('sends the decisions and spec files by absolute path', async () => {
    scratchFile('decisions.json', [])
    scratchFile('logic.md', '# Spec')

    await BRAINSTORM_HANDLERS['brainstorm decide'](ctx({ file: 'decisions.json' }))
    await BRAINSTORM_HANDLERS['brainstorm spec'](ctx({ file: 'logic.md' }))

    expect(brainstormCalls().map(([method]) => method)).toEqual([
      'agentSession.brainstorm.decide',
      'agentSession.brainstorm.spec'
    ])
    expect(brainstormCalls()[0]?.[1]).toMatchObject({ file: join(scratch, 'decisions.json') })
    expect(brainstormCalls()[1]?.[1]).toMatchObject({ file: join(scratch, 'logic.md') })
  })

  it('sends a reply with its thread and resolution', async () => {
    await BRAINSTORM_HANDLERS['brainstorm reply'](
      ctx({ thread: 'thread-1', text: 'Moved it.', resolve: 'addressed' })
    )
    await BRAINSTORM_HANDLERS['brainstorm reply'](ctx({ thread: 'thread-2', text: 'Noted.' }))

    expect(brainstormCalls()[0]).toEqual([
      'agentSession.brainstorm.reply',
      expect.objectContaining({ threadId: 'thread-1', text: 'Moved it.', resolve: 'addressed' })
    ])
    expect(brainstormCalls()[1]?.[1]).not.toHaveProperty('resolve')
    await expect(
      BRAINSTORM_HANDLERS['brainstorm reply'](ctx({ thread: 't', text: 'x', resolve: 'done' }))
    ).rejects.toThrow(/--resolve must be addressed, not-addressed/)
  })

  it('sends a mock with its version, screens file and optional changed file', async () => {
    scratchFile('mock-v2.html', '<main></main>')
    scratchFile('screens.json', { ui_layer: true, screens: [] })
    scratchFile('changed-v2.json', { changed: ['new-export-btn'] })

    await BRAINSTORM_HANDLERS['brainstorm mock'](
      ctx({
        file: 'mock-v2.html',
        version: '2',
        screens: 'screens.json',
        changed: 'changed-v2.json'
      })
    )
    await BRAINSTORM_HANDLERS['brainstorm mock'](
      ctx({ file: 'mock-v2.html', version: '1', screens: 'screens.json' })
    )

    expect(brainstormCalls()[0]).toEqual([
      'agentSession.brainstorm.mock',
      expect.objectContaining({
        file: join(scratch, 'mock-v2.html'),
        version: 2,
        screensFile: join(scratch, 'screens.json'),
        changedFile: join(scratch, 'changed-v2.json')
      })
    ])
    expect(brainstormCalls()[1]?.[1]).not.toHaveProperty('changedFile')
  })

  it('refuses a mock version that is not a whole number from 1', async () => {
    scratchFile('mock.html', '')
    scratchFile('screens.json', {})

    for (const version of ['0', '1.5', 'two']) {
      await expect(
        BRAINSTORM_HANDLERS['brainstorm mock'](
          ctx({ file: 'mock.html', version, screens: 'screens.json' })
        )
      ).rejects.toThrow(/--version must be a whole number/)
    }
    expect(callMock).not.toHaveBeenCalled()
  })
})
