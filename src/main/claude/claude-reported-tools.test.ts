import { describe, expect, it, vi } from 'vitest'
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

async function readOnlyClaude(isReadOnly = true) {
  const claude = fakeClaude()
  const events: ClaudeStructuredSessionEvent[] = []
  await acquired(claude, isReadOnly ? { readOnlyCallRefusal: () => null } : {}, events)
  const connection = claude.connections[0]
  if (!connection) {
    throw new Error('Expected a connection')
  }
  return { connection, events }
}

describe('the tools Claude reports in a chat that only reads', () => {
  it.each([
    { name: 'one tool more', tools: ['Read', 'Grep', 'Glob', 'Bash'] },
    { name: 'a tool of a server', tools: ['Read', 'mcp__github__get_issue'] },
    { name: 'an entry it cannot read', tools: ['Read', 7] },
    { name: 'no list', tools: undefined }
  ])('closes the chat for $name', async ({ tools }) => {
    const { connection, events } = await readOnlyClaude()

    connection.handlers.onMessage?.(init({ tools }))

    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'ended',
          cause: 'unexpected-exit',
          failure: expect.objectContaining({ kind: 'isolationUnavailable' })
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
