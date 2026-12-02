import { describe, expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../shared/agent-session-journal-types'
import type {
  NativeChatSkillEngine,
  SharedSkill,
  SharedSkillLaunch,
  SharedSkillViewEntry
} from '../../../shared/native-chat-shared-skills'
import { detectSkillUse, isClaudeSkillToolCall } from './shared-skill-use-detection'

const PERSONAL = { kind: 'personal', label: 'Personal' } as const

function entry(
  name: string,
  over: { engineName?: string; enginePath?: string; linkName?: string; copies?: string[] } = {}
): SharedSkillViewEntry {
  const file = `/skills/${name}/SKILL.md`
  const skill: SharedSkill = {
    key: `key:${name}`,
    displayName: name,
    frontmatterName: name,
    description: '',
    source: PERSONAL,
    directoryPath: `/skills/${name}`,
    skillFilePath: file,
    copies: over.copies ?? [file],
    contentHash: `hash:${name}`,
    shared: true
  }
  return {
    skill,
    state: 'delivered',
    engineName: over.engineName ?? name,
    ...(over.enginePath ? { enginePath: over.enginePath } : {}),
    ...(over.linkName ? { linkName: over.linkName } : {})
  }
}

function launchOf(
  engine: NativeChatSkillEngine,
  entries: SharedSkillViewEntry[]
): SharedSkillLaunch {
  return {
    view: { engine, channel: 'claude', entries },
    bundle: {
      root: '/bundle',
      skillRoot: '/bundle/roots',
      claudeAddDir: '/bundle/claude',
      claudePluginDirs: [],
      pluginDir: '/bundle/plugin'
    },
    snapshot: { builtAt: 1, entries: [] },
    deliveryRefused: false
  }
}

function toolCall(name: string, input: unknown): AgentJournalItemBody {
  return { kind: 'tool-call', name, input, state: 'running' }
}

describe('detectSkillUse', () => {
  it('reads Claude Skill tool calls against the view engine names', () => {
    const launch = launchOf('claude', [entry('review', { engineName: 'plugin:review' })])
    expect(
      detectSkillUse({
        engine: 'claude',
        item: toolCall('Skill', { skill: 'plugin:review' }),
        launch
      })
    ).toEqual({
      name: 'review',
      path: '/skills/review/SKILL.md',
      source: PERSONAL,
      origin: 'agent'
    })
    expect(
      detectSkillUse({
        engine: 'claude',
        item: toolCall('Skill', { skill: '/plugin:review' }),
        launch
      })
    ).not.toBeNull()
  })

  it('ignores a Claude Skill call naming a skill outside the view, and other Claude tools', () => {
    const launch = launchOf('claude', [entry('review')])
    expect(
      detectSkillUse({ engine: 'claude', item: toolCall('Skill', { skill: 'unknown' }), launch })
    ).toBeNull()
    expect(
      detectSkillUse({
        engine: 'claude',
        item: toolCall('Read', { file_path: '/skills/review/SKILL.md' }),
        launch
      })
    ).toBeNull()
  })

  it('finds a Codex command that names a SKILL.md the engine loaded', () => {
    const launch = launchOf('codex', [
      entry('deploy', { enginePath: '/private/skills/deploy/SKILL.md' })
    ])
    const use = detectSkillUse({
      engine: 'codex',
      item: toolCall('shell', { command: ['bash', '-lc', 'cat /private/skills/deploy/SKILL.md'] }),
      launch
    })
    expect(use).toMatchObject({ name: 'deploy', path: '/private/skills/deploy/SKILL.md' })
  })

  it('finds a pi read of a copy or of the bundle link', () => {
    const launch = launchOf('pi', [
      entry('tidy', {
        linkName: 'tidy',
        copies: ['/skills/tidy/SKILL.md', '/elsewhere/tidy/SKILL.md']
      })
    ])
    for (const path of ['/elsewhere/tidy/SKILL.md', '/bundle/roots/tidy/SKILL.md']) {
      expect(detectSkillUse({ engine: 'pi', item: toolCall('read', { path }), launch })?.name).toBe(
        'tidy'
      )
    }
  })

  it('ignores unrelated files, near-miss paths, other item kinds and a missing launch', () => {
    const launch = launchOf('pi', [entry('tidy')])
    expect(
      detectSkillUse({
        engine: 'pi',
        item: toolCall('read', { path: '/skills/other/SKILL.md' }),
        launch
      })
    ).toBeNull()
    expect(
      detectSkillUse({
        engine: 'pi',
        item: toolCall('read', { path: '/skills/tidy/SKILL.md.bak' }),
        launch
      })
    ).toBeNull()
    expect(
      detectSkillUse({
        engine: 'pi',
        item: toolCall('read', { path: '/unrelated/skills/tidy/SKILL.md' }),
        launch
      })
    ).toBeNull()
    expect(
      detectSkillUse({
        engine: 'pi',
        item: toolCall('bash', { command: 'cat /unrelated/skills/tidy/SKILL.md' }),
        launch
      })
    ).toBeNull()
    expect(
      detectSkillUse({
        engine: 'pi',
        item: { kind: 'status', text: '/skills/tidy/SKILL.md' },
        launch
      })
    ).toBeNull()
    expect(
      detectSkillUse({
        engine: 'pi',
        item: toolCall('read', { path: '/skills/tidy/SKILL.md' }),
        launch: undefined
      })
    ).toBeNull()
  })
})

describe('detectSkillUse path boundaries', () => {
  it.each([
    ['a quoted path', 'cat "/skills/tidy/SKILL.md"'],
    ['a path after whitespace', 'head -5 /skills/tidy/SKILL.md'],
    ['a path after a newline', 'cd /tmp\n/skills/tidy/SKILL.md'],
    ['a path after an equals sign', 'FILE=/skills/tidy/SKILL.md ./run'],
    ['a path in parentheses', '(cat /skills/tidy/SKILL.md)']
  ])('matches %s', (_label, command) => {
    const launch = launchOf('pi', [entry('tidy')])
    expect(
      detectSkillUse({ engine: 'pi', item: toolCall('bash', { command }), launch })?.name
    ).toBe('tidy')
  })
})

describe('isClaudeSkillToolCall', () => {
  it('is true only for Claude Skill tool calls', () => {
    expect(isClaudeSkillToolCall('claude', toolCall('Skill', {}))).toBe(true)
    expect(isClaudeSkillToolCall('pi', toolCall('Skill', {}))).toBe(false)
    expect(isClaudeSkillToolCall('claude', toolCall('Read', {}))).toBe(false)
  })
})
