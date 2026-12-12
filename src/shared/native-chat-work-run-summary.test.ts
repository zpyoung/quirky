import { describe, expect, it } from 'vitest'
import {
  nativeChatWorkRunPhraseEnglish,
  nativeChatWorkRunPhrases,
  summarizeNativeChatWorkRun
} from './native-chat-work-run-summary'
import {
  nativeChatWorkRunTestVerdict,
  type NativeChatWorkRunStep
} from './native-chat-work-run-steps'

const tool = (
  key: string,
  name: string,
  input: unknown = {},
  extra: Partial<Extract<NativeChatWorkRunStep, { kind: 'tool' }>> = {}
): NativeChatWorkRunStep => ({ key, kind: 'tool', name, input, outcome: 'completed', ...extra })

const words = (steps: NativeChatWorkRunStep[]) =>
  nativeChatWorkRunPhrases(summarizeNativeChatWorkRun(steps))
    .map(({ phrase, count }) => nativeChatWorkRunPhraseEnglish(phrase, count))
    .join(', ')

describe('summarizeNativeChatWorkRun', () => {
  it('counts a command whose tests failed as failed although it exited 0', () => {
    const steps: NativeChatWorkRunStep[] = [
      tool(
        '1',
        'Bash',
        { command: 'pytest || true' },
        {
          exitCode: 0,
          ...nativeChatWorkRunTestVerdict({ state: 'failed', failed: 1 })
        }
      ),
      tool('2', 'Bash', {}, { exitCode: 0, ...nativeChatWorkRunTestVerdict({ state: 'passed' }) })
    ]
    expect(summarizeNativeChatWorkRun(steps).failed).toBe(1)
  })

  it('reads one thought and four commands as SC-4 words them', () => {
    const steps: NativeChatWorkRunStep[] = [
      { key: 't', kind: 'thought', running: false },
      tool('1', 'Bash'),
      tool('2', 'Bash'),
      tool('3', 'Bash'),
      tool('4', 'Bash')
    ]
    expect(words(steps)).toBe('thought, ran 4 commands')
    expect(summarizeNativeChatWorkRun(steps).categories).toEqual(['exec'])
  })

  it('reads several thoughts as one bare verb, as the mock words them', () => {
    const steps: NativeChatWorkRunStep[] = [
      { key: 't1', kind: 'thought', running: false },
      tool('1', 'Bash'),
      { key: 't2', kind: 'thought', running: false }
    ]
    expect(words(steps)).toBe('thought, ran 1 command')
  })

  it('counts edits by distinct path and path-less edits as operations', () => {
    const summary = summarizeNativeChatWorkRun([
      tool('1', 'Edit', { file_path: 'a.ts' }),
      tool('2', 'Edit', { file_path: 'a.ts' }),
      tool('3', 'Write', { file_path: 'b.ts' }),
      tool('4', 'apply_patch', 'raw patch text')
    ])
    expect(summary).toMatchObject({ editedFiles: 2, editOperations: 1 })
  })

  it('keeps unknown calls neutral and permission decisions apart from commands', () => {
    const summary = summarizeNativeChatWorkRun([
      tool('1', 'mcp__linear__create_issue'),
      tool('2', 'Grep'),
      { key: 'a', kind: 'approval', decision: 'allowed' },
      { key: 'd', kind: 'approval', decision: 'denied' },
      { key: 'c', kind: 'approval', decision: 'cancelled' },
      { key: 's', kind: 'skill' }
    ])
    expect(summary).toMatchObject({
      otherTools: 1,
      searches: 1,
      commands: 0,
      allowed: 1,
      denied: 1,
      cancelled: 1,
      decided: 0,
      skills: 1,
      categories: ['search']
    })
  })

  it('counts only finished steps of a live run and flags failures by exit code', () => {
    const summary = summarizeNativeChatWorkRun([
      tool('1', 'Bash', {}, { exitCode: 1 }),
      tool('2', 'Bash'),
      tool('3', 'Bash', {}, { outcome: 'running' }),
      { key: 't', kind: 'thought', running: true }
    ])
    expect(summary).toMatchObject({ commands: 2, failed: 1, running: 2, thoughts: 0 })
  })

  it('draws no dot for a category whose only call is still running', () => {
    const summary = summarizeNativeChatWorkRun([
      tool('1', 'Read', { file_path: 'a.ts' }),
      tool('2', 'Bash', {}, { outcome: 'running' })
    ])
    expect(summary).toMatchObject({ reads: 1, commands: 0, categories: ['read'] })
  })
})
