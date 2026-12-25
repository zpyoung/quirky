import { afterEach, describe, expect, it } from 'vitest'
import type { AgentSessionPeerOf } from '../../shared/consult/consult-peer-record'
import { installReadOnlySessionSource } from '../native-chat/read-only-session-gate'
import { applyAcpMessageOptions } from './acp-message-execution-options'
import { AcpStructuredOptions } from './acp-structured-options'

const SESSION = 'peer-session'

const PEER_OF: AgentSessionPeerOf = {
  leadSessionId: 'lead',
  peerKey: 'saved:neon',
  peer: {
    name: 'neon',
    agent: 'omp',
    model: 'openai/gpt-6-luna',
    effort: null,
    color: 'peer-1',
    harnessVersion: null
  },
  lastContextItemId: null,
  retiredAt: null
}

// omp's shape: a model option, and one thinking option for the model it runs, no per-model menus
function ompSession(): Parameters<typeof applyAcpMessageOptions>[0] {
  const options = new AcpStructuredOptions()
  options.adoptSession(
    {
      configOptions: [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'google/gemini-4-neon',
          options: [
            { value: 'google/gemini-4-neon', name: 'Neon' },
            { value: 'openai/gpt-6-luna', name: 'Luna' }
          ]
        },
        {
          id: 'thinking',
          name: 'Thinking',
          category: 'thought_level',
          type: 'select',
          currentValue: 'medium',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' }
          ]
        }
      ]
    },
    'new'
  )
  return { sessionId: SESSION, options, spec: { dialect: {} } }
}

afterEach(() => installReadOnlySessionSource(null))

describe('applyAcpMessageOptions on a model whose default effort is unknown', () => {
  it('runs a peer that named no effort at the effort its harness resolves', async () => {
    installReadOnlySessionSource((sessionId) =>
      sessionId === SESSION ? { peerOf: PEER_OF } : undefined
    )
    const writes: [string, string][] = []

    await expect(
      applyAcpMessageOptions(
        ompSession(),
        { model: 'openai/gpt-6-luna' },
        async (key, value) => writes.push([key, value]),
        () => true
      )
    ).resolves.toBe(true)
    expect(writes).toEqual([['model', 'openai/gpt-6-luna']])
  })

  it('still refuses a chat that is not a peer', async () => {
    await expect(
      applyAcpMessageOptions(
        ompSession(),
        { model: 'openai/gpt-6-luna' },
        async () => undefined,
        () => true
      )
    ).rejects.toThrow('The default effort for this model is unknown')
  })
})
