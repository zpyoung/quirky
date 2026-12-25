import { afterEach, describe, expect, it, vi } from 'vitest'
import { installReadOnlySessionSource } from '../native-chat/read-only-session-gate'
import { claudeReadOnlyCallRefusal } from './claude-isolated-tool-access'
import type { ClaudeStructuredSessionEvent } from './claude-structured-session-adapter'
import {
  acquired,
  fakeClaude,
  PROVIDER_SESSION_ID,
  tick
} from './claude-structured-session-test-support'

const init = (fields: object) => ({
  type: 'system',
  subtype: 'init',
  session_id: PROVIDER_SESSION_ID,
  uuid: 'turn-init',
  model: 'claude-sonnet-5',
  ...fields
})

const judge = claudeReadOnlyCallRefusal({
  workspace: '/work/repo',
  ownFolder: '/tmp/own',
  claudeConfigDir: '/accounts/claude',
  providerSessionId: PROVIDER_SESSION_ID,
  isReadOnly: true
})

async function readOnlyClaude(isReadOnly = true) {
  const claude = fakeClaude()
  const events: ClaudeStructuredSessionEvent[] = []
  await acquired(claude, isReadOnly ? { readOnlyCallRefusal: judge } : {}, events)
  const connection = claude.connections[0]
  if (!connection) {
    throw new Error('Expected a connection')
  }
  return { connection, events }
}

describe('the tools Claude reports in a chat that only reads', () => {
  it.each([
    { name: 'one tool more', tools: ['Read', 'Grep', 'Glob', 'Bash'], reason: 'may have: Bash' },
    {
      name: 'a tool of a server',
      tools: ['Read', 'mcp__github__get_issue'],
      reason: 'mcp__github__get_issue'
    },
    { name: 'an entry it cannot read', tools: ['Read', 7], reason: 'non-string' },
    { name: 'no list', tools: undefined, reason: 'does not report' }
  ])('closes the chat for $name, and names it', async ({ tools, reason }) => {
    const { connection, events } = await readOnlyClaude()

    connection.handlers.onMessage?.(init({ tools }))

    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'ended',
          cause: 'unexpected-exit',
          failure: {
            kind: 'extraToolsOffered',
            detail: { audience: 'log', text: expect.stringContaining(reason) }
          }
        })
      )
    )
    expect(connection.closeCount).toBeGreaterThanOrEqual(1)
  })

  it('goes on with its three tools, or fewer, and checks each later turn too', async () => {
    const { connection } = await readOnlyClaude()
    connection.handlers.onMessage?.(init({ tools: ['Read', 'Grep', 'Glob'] }))
    connection.handlers.onMessage?.(init({ tools: ['Read'] }))
    await tick()
    expect(connection.closeCount).toBe(0)

    connection.handlers.onMessage?.(init({ tools: ['Read', 'Write'] }))
    await vi.waitFor(() => expect(connection.closeCount).toBeGreaterThanOrEqual(1))
  })

  it('leaves every other chat alone', async () => {
    const { connection } = await readOnlyClaude(false)
    connection.handlers.onMessage?.(init({ tools: ['Read', 'Bash'] }))
    await tick()
    expect(connection.closeCount).toBe(0)
  })
})

describe('the calls Claude asks about in a chat that only reads', () => {
  afterEach(() => installReadOnlySessionSource(null))

  it('are judged by the launch of that chat', async () => {
    installReadOnlySessionSource(() => ({
      launchBounds: { v: 1, isIsolated: true, access: 'read-only' }
    }))
    const { connection } = await readOnlyClaude()
    const behavior = async (tool: string, input: Record<string, unknown>) =>
      (
        await connection.handlers.canUseTool?.(tool, input, {
          requestId: 'request-1',
          toolUseID: 'tool-1',
          signal: new AbortController().signal
        })
      )?.behavior

    expect(await behavior('Read', { file_path: '/work/repo/a.ts' })).toBe('allow')
    expect(await behavior('Read', { file_path: '/work/other/a.ts' })).toBe('deny')
    expect(await behavior('Bash', { command: 'ls' })).toBe('deny')
    expect(await behavior('Write', { file_path: '/work/repo/a.ts' })).toBe('deny')
  })
})
