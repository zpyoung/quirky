import { describe, expect, it, vi } from 'vitest'
import { createStructuredAgentSessionRewindCheckpoints } from '../../checkpoints/rewind-checkpoint-host'

type Chat = {
  workspaceId: string
  cwd: string
  name?: string
  running: boolean
  isTask?: true
}

function hostWith(chats: Record<string, Chat>, terminalAgentWorking: boolean) {
  const readHost = () => ({
    deps: {
      store: {
        getRecord: (sessionId: string) => {
          const chat = chats[sessionId]
          return chat
            ? {
                location: { workspaceId: chat.workspaceId },
                launchDirectory: chat.cwd,
                ...(chat.isTask ? { peerOf: { task: {} } } : {}),
                ...(chat.name ? { conversationName: chat.name } : {})
              }
            : null
        }
      },
      hasWorkingTerminalAgent: vi.fn(async () => terminalAgentWorking)
    },
    sessions: new Map(Object.keys(chats).map((sessionId) => [sessionId, {}])),
    conversationDelivery: { loop: { isRunning: (id: string) => chats[id]?.running === true } },
    runtimeState: {},
    clientDelivery: { childWorkOpen: () => false }
  })
  return createStructuredAgentSessionRewindCheckpoints(
    // SAFETY: listing writers reads only the members faked above.
    readHost as unknown as Parameters<typeof createStructuredAgentSessionRewindCheckpoints>[0]
  )
}

describe('active writers in a workspace', () => {
  it('names every other chat that can write in an overlapping folder, and a terminal agent', async () => {
    const checkpoints = hostWith(
      {
        me: { workspaceId: 'w1', cwd: '/repo', name: 'Mine', running: true },
        sibling: { workspaceId: 'w1', cwd: '/repo', name: 'Fix the build', running: true },
        nested: { workspaceId: 'w2', cwd: '/repo/packages/web', running: true },
        specialist: { workspaceId: 'w1', cwd: '/repo', running: true, isTask: true },
        elsewhere: { workspaceId: 'w3', cwd: '/other', name: 'Elsewhere', running: true }
      },
      true
    )

    expect(await checkpoints.listActiveWriters('/repo', 'me')).toEqual([
      { kind: 'chat', name: 'Fix the build' },
      { kind: 'chat', name: 'Another chat' },
      { kind: 'terminal-agent', name: 'Terminal agent' }
    ])
  })

  it('is empty when nothing else is working', async () => {
    const checkpoints = hostWith({ me: { workspaceId: 'w1', cwd: '/repo', running: true } }, false)

    expect(await checkpoints.listActiveWriters('/repo', 'me')).toEqual([])
  })
})
