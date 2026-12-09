import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const callMock = vi.hoisted(() => vi.fn())
const getTerminalHandleMock = vi.hoisted(() => vi.fn())
const originalTerminalHandle = process.env.QUIRKY_TERMINAL_HANDLE

// Why: isolate flag-to-RPC mapping; printResult only writes output.
vi.mock('../format', () => ({ printResult: vi.fn() }))
vi.mock('../selectors', () => ({ getTerminalHandle: getTerminalHandleMock }))

import { ORCHESTRATION_HANDLERS } from './orchestration'

describe('orchestration task-create CLI mapping', () => {
  beforeEach(() => {
    callMock.mockReset()
    getTerminalHandleMock.mockReset()
    process.env.QUIRKY_TERMINAL_HANDLE = 'term_creator'
  })

  afterEach(() => {
    if (originalTerminalHandle === undefined) {
      delete process.env.QUIRKY_TERMINAL_HANDLE
    } else {
      process.env.QUIRKY_TERMINAL_HANDLE = originalTerminalHandle
    }
  })

  it('passes PowerShell-stripped deps through to the runtime', async () => {
    callMock
      .mockResolvedValueOnce({ result: { identity: { handle: 'term_creator', live: true } } })
      .mockResolvedValueOnce({ result: { task: { id: 'task_2', status: 'pending' } } })

    await ORCHESTRATION_HANDLERS['orchestration task-create']({
      flags: new Map<string, string | boolean>([
        ['spec', 'do child work'],
        ['deps', '[task_b2a580db74d8]']
      ]),
      client: { call: callMock },
      cwd: '/tmp/repo',
      json: true
    } as never)

    expect(callMock).toHaveBeenNthCalledWith(2, 'orchestration.taskCreate', {
      spec: 'do child work',
      taskTitle: undefined,
      displayName: undefined,
      deps: '[task_b2a580db74d8]',
      parent: undefined,
      run: undefined,
      callerTerminalHandle: 'term_creator'
    })
    expect(getTerminalHandleMock).not.toHaveBeenCalled()
  })

  it('reads a relative --spec-file without stripping multiline instructions', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'quirky-task-spec-'))
    try {
      const spec = 'Edit only src/task.ts.\n\nKeep the old wire format.\n'
      await writeFile(join(cwd, 'task.md'), `\uFEFF${spec}`)
      callMock
        .mockResolvedValueOnce({ result: { identity: { handle: 'term_creator', live: true } } })
        .mockResolvedValueOnce({ result: { task: { id: 'task_2', status: 'pending' } } })
      await ORCHESTRATION_HANDLERS['orchestration task-create']({
        flags: new Map([['spec-file', 'task.md']]),
        client: { call: callMock },
        cwd,
        json: true
      } as never)
      expect(callMock).toHaveBeenCalledWith(
        'orchestration.taskCreate',
        expect.objectContaining({ spec })
      )
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })
})
