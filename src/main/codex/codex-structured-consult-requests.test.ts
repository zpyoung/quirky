import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CONSULT_PEER_QUESTION_REPLY,
  installReadOnlySessionSource
} from '../native-chat/read-only-session-gate'
import { installHostWithLimitedChat } from '../native-chat/limited-chat-session-test-support'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { AgentSessionPeerOf } from '../../shared/consult/consult-peer-record'
import {
  answerCodexPeerRequest,
  approveCodexLeadConsult,
  unwrapLoginShell
} from './codex-structured-consult-requests'

const PEER: AgentSessionPeerOf = {
  leadSessionId: 'lead-1',
  peerKey: 'saved:neon',
  peer: {
    name: 'neon',
    agent: 'codex',
    model: 'gpt-5',
    effort: null,
    color: 'peer-1',
    harnessVersion: null
  },
  lastContextItemId: null,
  retiredAt: null
}

function connection() {
  return { respond: vi.fn(), respondWithError: vi.fn() }
}

// The shape codex 0.153.0 sends in the Ask preset for a lead's consult.
function commandApproval(command: string) {
  return {
    id: 7,
    method: 'item/commandExecution/requestApproval',
    params: {
      threadId: 't',
      turnId: 'u',
      itemId: 'i',
      command,
      commandActions: [{ type: 'unknown', command: 'quirky consult neon "x"' }]
    }
  }
}

afterEach(() => {
  installReadOnlySessionSource(null)
  setStructuredAgentSessionHost(null)
})

describe('Codex peer requests', () => {
  it('declines command and file-change approvals and answers questions with the consulted text', () => {
    installReadOnlySessionSource(() => ({ peerOf: PEER }))
    const conn = connection()

    expect(answerCodexPeerRequest('s', conn, commandApproval('/bin/zsh -lc ls'))).toBe(true)
    expect(
      answerCodexPeerRequest('s', conn, {
        id: 8,
        method: 'item/fileChange/requestApproval',
        params: {}
      })
    ).toBe(true)
    expect(
      answerCodexPeerRequest('s', conn, {
        id: 9,
        method: 'item/tool/requestUserInput',
        params: { questions: [{ id: 'q1' }, { id: 'q2' }] }
      })
    ).toBe(true)

    expect(conn.respond.mock.calls).toEqual([
      [7, { decision: 'decline' }],
      [8, { decision: 'decline' }],
      [
        9,
        {
          answers: {
            q1: { answers: [CONSULT_PEER_QUESTION_REPLY] },
            q2: { answers: [CONSULT_PEER_QUESTION_REPLY] }
          }
        }
      ]
    ])
  })

  it('leaves a non-peer to the normal path', () => {
    const conn = connection()
    expect(answerCodexPeerRequest('s', conn, commandApproval('ls'))).toBe(false)
    expect(conn.respond).not.toHaveBeenCalled()
  })

  it('keeps declining for a retired peer whose child still runs', () => {
    installReadOnlySessionSource(() => ({ peerOf: { ...PEER, retiredAt: 3 } }))
    const conn = connection()
    expect(answerCodexPeerRequest('s', conn, commandApproval('/bin/zsh -lc ls'))).toBe(true)
    expect(conn.respond).toHaveBeenCalledWith(7, { decision: 'decline' })
  })
})

describe("a Codex lead's quirky consult", () => {
  it('accepts the measured login-shell wrapper around a lone consult', () => {
    const conn = connection()
    const request = commandApproval(`/bin/zsh -lc 'quirky consult neon "is the cache key stable?"'`)

    expect(approveCodexLeadConsult('s', conn, request)).toBe(true)
    expect(conn.respond).toHaveBeenCalledWith(7, { decision: 'accept' })
  })

  it.each([
    [`/bin/zsh -lc 'quirky consult neon "x" && rm -rf build'`],
    [`/bin/zsh -lc 'quirky consult neon "x"' ; rm -rf build`],
    [`/bin/zsh -lc '/bin/zsh -lc '"'"'quirky consult neon x'"'"''`],
    [`/bin/zsh -lc 'quirky consult neon "$(cat secrets)"'`],
    [`quirky consult neon "x" | tee out`],
    [`/bin/zsh -lc 'quirky consult neon "x" | tee out'`],
    [`/bin/zsh -lc 'quirky consult neon "x"; rm -rf build'`],
    [`/bin/zsh -lc 'quirky consult neon "x" || rm -rf build'`],
    [`/bin/zsh -lc 'quirky consult neon "x" & rm -rf build'`],
    [`/bin/zsh -lc 'quirky consult neon "x" > out'`],
    [`/bin/zsh -lc 'quirky consult neon "x"\nrm -rf build'`],
    ["/bin/zsh -lc 'quirky consult neon `cat secrets`'"],
    [`/bin/bash -lc 'quirky consult neon "x" && rm -rf build'`]
  ])('leaves %s to the owner', (command) => {
    const conn = connection()
    expect(approveCodexLeadConsult('s', conn, commandApproval(command))).toBe(false)
    expect(conn.respond).not.toHaveBeenCalled()
  })

  it('leaves a consult from a chat with a limit to the owner', () => {
    installHostWithLimitedChat('s')
    const conn = connection()
    const request = commandApproval(`/bin/zsh -lc 'quirky consult neon "x"'`)
    expect(approveCodexLeadConsult('s', conn, request)).toBe(false)
    expect(conn.respond).not.toHaveBeenCalled()
  })

  it.each([null, 3])('never accepts for a peer (retiredAt %s)', (retiredAt) => {
    installReadOnlySessionSource(() => ({ peerOf: { ...PEER, retiredAt } }))
    const conn = connection()
    const request = commandApproval(`/bin/zsh -lc 'quirky consult neon "x"'`)
    expect(approveCodexLeadConsult('s', conn, request)).toBe(false)
  })
})

describe('unwrapLoginShell', () => {
  it("restores a brief's apostrophe from the shell's quote escape", () => {
    expect(unwrapLoginShell(`/bin/zsh -lc 'quirky consult neon "what'"'"'s wrong?"'`)).toBe(
      `quirky consult neon "what's wrong?"`
    )
  })

  it('leaves a line it cannot re-quote exactly as it was', () => {
    const odd = `/bin/zsh -lc 'quirky consult neon 'x''`
    expect(unwrapLoginShell(odd)).toBe(odd)
  })
})
