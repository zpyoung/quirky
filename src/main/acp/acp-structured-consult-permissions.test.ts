import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from './acp-dialects/antigravity-dialect'
import type { RequestPermissionRequest } from './generated/acp-protocol.generated'
import {
  acpBrainstormResponse,
  acpLeadConsultResponse,
  acpPeerPermissionResponse
} from './acp-structured-consult-permissions'

const GATE = {
  scratchDir: '/state/chat-scratch/0123456789abcdef0123456789abcdef',
  sessionFolder: '/workspace/project/.quirky/brainstorms/csv-export'
}
const FOREIGN_DIALECT = {}
const OPTIONS = [
  { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' as const },
  { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' as const }
]
const ALLOWED = { outcome: { outcome: 'selected', optionId: 'allow-once' } }
const REFUSED = { outcome: { outcome: 'selected', optionId: 'reject-once' } }
const CONSULT = 'quirky consult neon "is the cache key stable?"'
const BRAINSTORM_STEP = 'quirky brainstorm step --file /state/chat-scratch/x/step.json'

function request(
  toolCall: Partial<RequestPermissionRequest['toolCall']>,
  options: RequestPermissionRequest['options'] = OPTIONS
): RequestPermissionRequest {
  return {
    sessionId: 'acp-session-1',
    toolCall: { toolCallId: 'call-1', title: 'Tool', ...toolCall },
    options
  }
}

const execute = (rawInput: unknown) => request({ kind: 'execute', rawInput })

describe("a lead's lone consult, read as the Antigravity dialect reads its command", () => {
  it.each([
    ['CommandLine', { CommandLine: CONSULT }],
    ['command_line', { command_line: CONSULT }],
    ['commandLine', { commandLine: CONSULT }],
    ['the plain command field, as before', { command: CONSULT }]
  ])('allows it in %s', (_field, rawInput) => {
    expect(acpLeadConsultResponse(execute(rawInput), ANTIGRAVITY_ACP_DIALECT)).toEqual(ALLOWED)
  })

  it.each([
    ['a compound command', execute({ CommandLine: `${CONSULT}; rm -rf build` })],
    ['another command', execute({ CommandLine: 'ls -la' })],
    ['a command piped on', execute({ CommandLine: `${CONSULT} | sh` })],
    ['no command at all', request({ kind: 'execute' })],
    ['a command that is not text', execute({ CommandLine: 42 })],
    ['a field no dialect names', execute({ Command: CONSULT })],
    [
      'a tool call that is not a command',
      request({ kind: 'read', rawInput: { CommandLine: CONSULT } })
    ],
    [
      'two fields that disagree, where the dialect field is not a consult',
      execute({ CommandLine: 'ls -la', command: CONSULT })
    ],
    [
      'a request offering no way to allow',
      request({ kind: 'execute', rawInput: { CommandLine: CONSULT } }, [OPTIONS[1]!])
    ]
  ])('leaves %s to the normal path', (_label, input) => {
    expect(acpLeadConsultResponse(input, ANTIGRAVITY_ACP_DIALECT)).toBeNull()
  })

  it("does not read another dialect's command field", () => {
    expect(acpLeadConsultResponse(execute({ CommandLine: CONSULT }), FOREIGN_DIALECT)).toBeNull()
  })
})

describe('a read-only brainstorm, read as the Antigravity dialect reads its command', () => {
  it('allows its own read-only command in the dialect field', () => {
    expect(
      acpBrainstormResponse(
        GATE,
        execute({ CommandLine: BRAINSTORM_STEP }),
        ANTIGRAVITY_ACP_DIALECT
      )
    ).toEqual({ response: ALLOWED, verdict: 'allow' })
  })

  it('allows an edit inside the scratch folder and refuses one outside it', () => {
    const edit = (path: string) => request({ kind: 'edit', locations: [{ path }] })

    expect(
      acpBrainstormResponse(GATE, edit(`${GATE.scratchDir}/step.json`), ANTIGRAVITY_ACP_DIALECT)
    ).toEqual({ response: ALLOWED, verdict: 'allow' })
    expect(
      acpBrainstormResponse(GATE, edit('/workspace/project/src/app.ts'), ANTIGRAVITY_ACP_DIALECT)
    ).toEqual({ response: REFUSED, verdict: 'deny' })
  })

  it('cancels a refusal the request offers no way to give', () => {
    const outside = request(
      { kind: 'edit', locations: [{ path: '/workspace/project/src/app.ts' }] },
      [OPTIONS[0]!]
    )

    expect(acpBrainstormResponse(GATE, outside, ANTIGRAVITY_ACP_DIALECT)).toEqual({
      response: { outcome: { outcome: 'cancelled' } },
      verdict: 'deny'
    })
  })

  it.each([
    ['a command it cannot prove harmless', execute({ CommandLine: 'rm -rf build' })],
    ['a compound command', execute({ CommandLine: `${BRAINSTORM_STEP}; rm -rf build` })],
    ['no command at all', request({ kind: 'execute' })],
    ['a command that is not text', execute({ CommandLine: 42 })],
    [
      'two fields that disagree, where the dialect field is not read-only',
      execute({ CommandLine: 'rm -rf build', command: BRAINSTORM_STEP })
    ]
  ])('leaves %s to the owner', (_label, input) => {
    expect(acpBrainstormResponse(GATE, input, ANTIGRAVITY_ACP_DIALECT)).toBeNull()
  })

  it("does not read another dialect's command field", () => {
    expect(
      acpBrainstormResponse(GATE, execute({ CommandLine: BRAINSTORM_STEP }), FOREIGN_DIALECT)
    ).toBeNull()
  })
})

describe('the consult peer gate, which the other two now match', () => {
  it('allows a read-only command and refuses a consult in the dialect field', () => {
    const readOnly = acpPeerPermissionResponse(
      execute({ CommandLine: 'ls -la' }),
      ANTIGRAVITY_ACP_DIALECT
    )
    const consult = acpPeerPermissionResponse(
      execute({ CommandLine: CONSULT }),
      ANTIGRAVITY_ACP_DIALECT
    )

    expect(readOnly).toEqual({ response: ALLOWED, verdict: 'allow' })
    expect(consult).toEqual({ response: REFUSED, verdict: 'deny' })
  })
})
