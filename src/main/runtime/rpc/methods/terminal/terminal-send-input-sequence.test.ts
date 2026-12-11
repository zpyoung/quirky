import { describe, expect, it } from 'vitest'
import type { QuirkyRuntimeService } from '../../../quirky-runtime'
import type { RpcContext } from '../../core'
import {
  TERMINAL_INPUT_SESSION_METHOD,
  withTerminalInputSequence
} from './terminal-send-input-sequence'

const client = { id: 'phone', type: 'mobile' } as const
const terminal = 'test-terminal'
const ptyId = 'test-pty'

function harness() {
  const writes: string[] = []
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let generation = 1
  let refuseFirst = false
  const mock = {
    resolveLiveLeafForHandle: () => ({ ptyId }),
    getTerminalPromptRequestBinding: () => ({
      ptyId,
      processIncarnation: `fixture-${generation}`,
      generation
    })
  }
  const context: RpcContext = {
    // SAFETY: only the two terminal binding reads above are used by the ordered adapter.
    runtime: mock as unknown as QuirkyRuntimeService,
    caller: { kind: 'paired-device', deviceId: 'test-device' },
    clientId: client.id
  }
  const send = withTerminalInputSequence(async (params, _context, beforeWrite) => {
    if (params.text === 'first') {
      started.resolve()
      await release.promise
      if (refuseFirst) {
        return { send: { handle: terminal, accepted: false, bytesWritten: 0 } }
      }
    }
    beforeWrite?.(ptyId)
    writes.push(params.text ?? '')
    return { send: { handle: terminal, accepted: true, bytesWritten: params.text?.length ?? 0 } }
  })
  const open = () => TERMINAL_INPUT_SESSION_METHOD.handler({ terminal, client }, context)
  return {
    send,
    context,
    writes,
    open,
    started: started.promise,
    release: release.resolve,
    replace: () => {
      generation += 1
    },
    refuse: () => {
      refuseFirst = true
    }
  }
}

describe('ordered paired terminal input', () => {
  it('admits ahead of a slow preflight, preserves order and applies a matching duplicate once', async () => {
    const h = harness()
    const { inputSessionId } = await h.open()
    if (!inputSessionId) {
      throw new Error('fixture did not open an ordered session')
    }
    const first = {
      terminal,
      client,
      text: 'first',
      inputSequence: { sessionId: inputSessionId, seq: 1 }
    }
    const second = {
      terminal,
      client,
      text: 'second',
      inputSequence: { sessionId: inputSessionId, seq: 2 }
    }
    const firstReply = h.send(first, h.context)
    await h.started
    const secondReply = h.send(second, h.context)
    const repeated = h.send(first, h.context)
    expect(h.writes).toEqual([])
    h.release()
    const replies = await Promise.all([firstReply, secondReply, repeated])
    expect(replies.map(({ send }) => send.accepted)).toEqual([true, true, true])
    expect(h.writes).toEqual(['first', 'second'])
  })

  it.each(['refused', 'replaced'] as const)(
    'drops queued suffixes when the in-flight binding is %s',
    async (reason) => {
      const h = harness()
      const { inputSessionId } = await h.open()
      if (!inputSessionId) {
        throw new Error('fixture did not open an ordered session')
      }
      const first = h.send(
        { terminal, client, text: 'first', inputSequence: { sessionId: inputSessionId, seq: 1 } },
        h.context
      )
      await h.started
      const second = h.send(
        { terminal, client, text: 'suffix', inputSequence: { sessionId: inputSessionId, seq: 2 } },
        h.context
      )
      if (reason === 'refused') {
        h.refuse()
      } else {
        h.replace()
      }
      h.release()
      const replies = await Promise.all([first, second])
      expect(replies.map(({ send }) => send.accepted)).toEqual([false, false])
      expect(h.writes).toEqual([])
    }
  )

  it('does not let a new ordered owner overtake a legacy send on the same terminal', async () => {
    const h = harness()
    const old = h.send({ terminal, client, text: 'first' }, h.context)
    await h.started
    const { inputSessionId } = await h.open()
    expect(inputSessionId).toBeNull()
    h.release()
    await old
    expect(h.writes).toEqual(['first'])
  })
})
