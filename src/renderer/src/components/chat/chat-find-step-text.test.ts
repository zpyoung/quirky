import { describe, expect, it } from 'vitest'
import type {
  AgentJournalApprovalItem,
  AgentJournalToolCallItem
} from '../../../../shared/agent-session-journal-types'
import {
  chatCurrentLoadedOutput,
  chatFindStepText,
  chatFindStepVersion,
  chatWorkRunCallText,
  createChatFindStepTextCache,
  type ChatFindStepWords
} from './chat-find-step-text'
import type { ChatTranscriptSource } from './chat-transcript-plan'

const words: ChatFindStepWords = { approvalDecision: () => 'Denied' }

function callSource(
  body: Partial<AgentJournalToolCallItem> = {},
  revision = 1,
  itemId = 'c1'
): ChatTranscriptSource {
  return {
    kind: 'call',
    call: {
      itemId,
      revision,
      sequence: 1,
      observedAt: 1_000,
      body: {
        kind: 'tool-call',
        name: 'Bash',
        input: { command: 'grep -r SkillFileSheet src' },
        state: 'completed',
        output: {
          head: 'src/SkillFileSheet.tsx',
          byteLength: 4_000,
          digest: 'd',
          truncated: true
        },
        ...body
      }
    }
  }
}

function approvalSource(resolution: AgentJournalApprovalItem['resolution']): ChatTranscriptSource {
  return {
    kind: 'block',
    block: {
      type: 'ask',
      item: {
        itemId: 'p1',
        revision: 2,
        sequence: 2,
        observedAt: 2_000,
        body: {
          kind: 'approval',
          title: 'Run command',
          detail: JSON.stringify({ command: 'rm -rf build' }),
          options: [{ id: 'deny', label: 'Deny' }],
          resolution
        }
      }
    }
  }
}

describe('chatFindStepText', () => {
  it("reads a call's label, argument, command and the output it holds", () => {
    const shown = chatWorkRunCallText('Bash', { command: 'grep -r SkillFileSheet src' })
    expect(chatFindStepText('s1', callSource(), undefined, words)).toEqual({
      key: 's1',
      fields: [
        { field: 'name', text: 'Bash' },
        ...(shown.arg ? [{ field: 'arg', text: shown.arg }] : []),
        { field: 'command', text: shown.command },
        { field: 'output', text: 'src/SkillFileSheet.tsx' }
      ]
    })
  })

  it('searches the full output once the reader loaded it, and leaves out what draws nothing', () => {
    const loaded = chatFindStepText('s1', callSource({ input: null }), 'full output', words)
    expect(loaded?.fields).toEqual([
      { field: 'name', text: 'Bash' },
      { field: 'output', text: 'full output' }
    ])
  })

  it("reads a thought's text and a skill's name", () => {
    expect(
      chatFindStepText(
        't1',
        {
          kind: 'block',
          block: {
            type: 'reasoning',
            itemId: 't1',
            text: 'Check SkillFileSheet first',
            streaming: false,
            observedAt: 1
          }
        },
        undefined,
        words
      )?.fields
    ).toEqual([{ field: 'text', text: 'Check SkillFileSheet first' }])
    expect(
      chatFindStepText(
        'k1',
        {
          kind: 'block',
          block: {
            type: 'skill-use',
            item: {
              itemId: 'k1',
              revision: 1,
              sequence: 1,
              observedAt: 1,
              body: {
                kind: 'skill-use',
                name: 'pdf',
                path: '/skills/pdf/SKILL.md',
                origin: 'agent'
              }
            }
          }
        },
        undefined,
        words
      )?.fields
    ).toEqual([{ field: 'name', text: 'pdf' }])
  })

  it("reads an answered approval's decision and subject, and nothing while it is open", () => {
    expect(
      chatFindStepText(
        'p1',
        approvalSource({
          state: 'resolved',
          selectedOptionId: 'deny',
          resolvedBy: null,
          resolvedAt: 3_000
        }),
        undefined,
        words
      )?.fields
    ).toEqual([
      { field: 'decision', text: 'Denied' },
      { field: 'subject', text: 'rm -rf build' }
    ])
    expect(
      chatFindStepText(
        'p1',
        approvalSource({
          state: 'pending',
          selectedOptionId: null,
          resolvedBy: null,
          resolvedAt: null
        }),
        undefined,
        words
      )
    ).toBeNull()
  })
})

describe('createChatFindStepTextCache', () => {
  it('keeps a step until its revision or loaded output changes', () => {
    const textOf = createChatFindStepTextCache(words)
    const first = textOf('s1', callSource({}, 1), undefined)
    expect(textOf('s1', callSource({}, 1), undefined)).toBe(first)
    expect(textOf('s1', callSource({}, 2), undefined)).not.toBe(first)
    const revised = textOf('s1', callSource({}, 2), undefined)
    expect(textOf('s1', callSource({}, 2), 'full output')).not.toBe(revised)
  })

  it('rereads a running step that settles into a later item with the same revision (SC-15)', () => {
    const textOf = createChatFindStepTextCache(words)
    const output = (head: string) => ({ head, byteLength: 4_000, digest: 'd', truncated: true })
    const running = callSource({ state: 'running', output: output('building') }, 1, 'c1')
    const settled = callSource(
      { state: 'completed', output: output('src/SkillFileSheet.tsx') },
      1,
      'c1-done'
    )
    expect(textOf('s1', running, undefined)?.fields).toContainEqual({
      field: 'output',
      text: 'building'
    })
    expect(textOf('s1', settled, undefined)?.fields).toContainEqual({
      field: 'output',
      text: 'src/SkillFileSheet.tsx'
    })
  })
})

describe('chatCurrentLoadedOutput', () => {
  it('drops output loaded for an earlier item once the step draws a later one (SC-15)', () => {
    const running = callSource({ state: 'running' }, 1, 'c1')
    const settled = callSource({ state: 'completed' }, 1, 'c1-done')
    const loaded = { version: chatFindStepVersion(running), output: 'partial log' }
    expect(chatCurrentLoadedOutput(loaded, running)).toBe('partial log')
    expect(chatCurrentLoadedOutput(loaded, settled)).toBeUndefined()
    expect(
      chatCurrentLoadedOutput(loaded, callSource({ state: 'running' }, 2, 'c1'))
    ).toBeUndefined()
  })
})

describe('chatWorkRunCallText', () => {
  it("draws a shell call's command line, not its input's JSON (SC-5)", () => {
    expect(
      chatWorkRunCallText('Bash', {
        command: 'pnpm vitest run src/main/native-chat/shared-skills',
        description: 'Run the shared skills tests'
      })
    ).toEqual({
      name: 'Run the shared skills tests',
      arg: 'pnpm vitest run src/main/native-chat/shared-skills',
      command: 'pnpm vitest run src/main/native-chat/shared-skills',
      shell: true
    })
  })

  it('keeps the whole input for a call that runs no command', () => {
    const read = chatWorkRunCallText('Read', { file_path: '/repo/src/a.ts', limit: 20 })
    expect(read.shell).toBe(false)
    expect(JSON.parse(read.command)).toEqual({ file_path: '/repo/src/a.ts', limit: 20 })
  })
})
