import { describe, expect, it } from 'vitest'
import type { AgentSessionSlashCommand } from '../../../../../shared/agent-session-wire'
import {
  brainstormIdeaFrom,
  composerCommandsFor,
  isDebateDraft,
  localCommands,
  parseDebateCommand,
  parsePickerCommand,
  switchArgumentQuery
} from './composer-commands'
import { skillPicksIn } from './composer-skill-picks'
import type { ComposerHarnessRow } from './composer-types'
import { skillMenuNotes } from './skill-menu-notes'
import { slashSuggestions, switchSuggestions } from './SuggestionList'

describe('composerCommandsFor', () => {
  it('lists compact and clear as host commands ahead of the agent commands', () => {
    const commands = composerCommandsFor({
      conversationCommands: ['clear', 'compact'],
      sessionCommands: [
        { name: 'review', kind: 'skill', description: 'Review a diff' },
        { name: 'compact', kind: 'command' }
      ]
    })
    expect(commands.map((command) => [command.name, command.kind])).toEqual([
      ['clear', 'host'],
      ['compact', 'host'],
      ['review', 'skill']
    ])
  })
})

describe('slashSuggestions', () => {
  const commands = composerCommandsFor({
    conversationCommands: ['clear', 'compact'],
    sessionCommands: [{ name: 'review', kind: 'skill' }]
  })

  it('routes compact through the host and sends agent commands as text', () => {
    const rows = slashSuggestions(commands, '', new Set())
    expect(rows.find((row) => row.label === '/compact')?.source).toBe('host')
    expect(rows.find((row) => row.label === '/review')?.source).toBe('agent')
  })

  it('narrows the list by what was typed after the slash', () => {
    expect(slashSuggestions(commands, 'comp', new Set()).map((row) => row.label)).toEqual([
      '/compact'
    ])
  })

  it('offers the composer’s own commands only where they can act', () => {
    expect(slashSuggestions(commands, 'mode', new Set()).map((row) => row.label)).toEqual([])
    expect(slashSuggestions(commands, 'mode', new Set(['mode'])).map((row) => row.source)).toEqual([
      'local'
    ])
  })

  it('has no /plan command because plan is a mode', () => {
    expect(
      slashSuggestions(commands, 'plan', new Set(['model', 'effort', 'mode', 'stop']))
    ).toEqual([])
  })
})

describe('parsePickerCommand', () => {
  it.each([
    ['/model', 'model', null],
    ['  /effort  ', 'effort', null],
    ['/mode plan', 'mode', 'plan'],
    ['/model Sonnet 5.5', 'model', 'Sonnet 5.5']
  ])('reads %j as a picker command', (text, command, argument) => {
    expect(parsePickerCommand(text)).toEqual({ command, argument })
  })

  it.each(['/modelx', '/plan', 'say /model', '/model sonnet\nand more', 'model'])(
    'leaves %j to be sent as a message',
    (text) => {
      expect(parsePickerCommand(text)).toBeNull()
    }
  )
})

describe('/brainstorm', () => {
  it('is a host row that fills its text in, and only where the host serves brainstorms', () => {
    const without = composerCommandsFor({ conversationCommands: ['clear'] })
    expect(without.some((command) => command.name === 'brainstorm')).toBe(false)
    const commands = composerCommandsFor({ conversationCommands: ['clear'], brainstorm: true })
    const rows = slashSuggestions(commands, 'brain', new Set())
    expect(rows.map((row) => [row.label, row.source, row.tag])).toEqual([
      ['/brainstorm <idea>', 'host', 'fills in']
    ])
    expect(commands.find((command) => command.name === 'brainstorm')?.insertText).toBe(
      '/brainstorm '
    )
  })

  it('takes the idea after the command, or the first message of a new brainstorm chat', () => {
    expect(brainstormIdeaFrom('/brainstorm CSV export ', false)).toBe('CSV export')
    expect(brainstormIdeaFrom('/brainstorm ', false)).toBeNull()
    expect(brainstormIdeaFrom('why not Parquet?', false)).toBeNull()
    expect(brainstormIdeaFrom('CSV export', true)).toBe('CSV export')
    expect(brainstormIdeaFrom('/brainstorm CSV export', true)).toBe('CSV export')
  })
})

describe('/debate', () => {
  it('is a host row that fills `/debate @@` in, and only where the host serves consults', () => {
    expect(composerCommandsFor({}).some((command) => command.name === 'debate')).toBe(false)
    const commands = composerCommandsFor({ consult: true })
    expect(commands.find((command) => command.name === 'debate')?.insertText).toBe('/debate @@')
    expect(slashSuggestions(commands, 'deb', new Set()).map((row) => row.tag)).toEqual(['fills in'])
  })

  it('reads a saved peer, rounds and topic', () => {
    expect(parseDebateCommand('/debate @@neon 3 is a per-worktree cache right?')).toEqual({
      peer: { kind: 'name', name: 'neon' },
      rounds: 3,
      topic: 'is a per-worktree cache right?'
    })
  })

  it('leaves rounds out when none is given, and reads an ad hoc harness/model peer', () => {
    expect(parseDebateCommand('/debate @@claude/opus-4.1 tabs or spaces?')).toEqual({
      peer: { kind: 'name', name: 'claude/opus-4.1' },
      topic: 'tabs or spaces?'
    })
  })

  it('keeps a number outside the rounds range in the topic instead of clamping it', () => {
    expect(parseDebateCommand('/debate @@neon 2024 roadmap')).toEqual({
      peer: { kind: 'name', name: 'neon' },
      topic: '2024 roadmap'
    })
  })

  it('is null without a peer or a topic, and for anything that is not a debate', () => {
    expect(parseDebateCommand('/debate @@neon')).toBeNull()
    expect(parseDebateCommand('/debate @@neon   ')).toBeNull()
    expect(parseDebateCommand('/debate is it safe?')).toBeNull()
    expect(parseDebateCommand('/debate is it safe @@neon')).toBeNull()
    expect(parseDebateCommand('ask @@neon /debate 3 why')).toBeNull()
    expect(isDebateDraft('/debate @@neon')).toBe(true)
    expect(isDebateDraft('/debater x')).toBe(false)
  })
})

describe('/switch', () => {
  const row = (overrides: Partial<ComposerHarnessRow>): ComposerHarnessRow => ({
    agent: 'codex',
    label: 'Codex',
    isCurrent: false,
    unavailableReason: null,
    startsOn: 'gpt-6 · high',
    usedHere: false,
    ...overrides
  })
  const harnesses = [
    row({ agent: 'claude', label: 'Claude', isCurrent: true }),
    row({}),
    row({ agent: 'pi', label: 'pi', startsOn: null }),
    row({ agent: 'omp', label: 'omp', unavailableReason: 'not installed on build-box' })
  ]

  it('is one of the composer’s own commands, offered only where a switch can act', () => {
    expect(localCommands().map((command) => command.name)).toContain('switch')
    expect(slashSuggestions([], 'swi', new Set(['switch'])).map((row) => row.source)).toEqual([
      'local'
    ])
    expect(slashSuggestions([], 'swi', new Set())).toEqual([])
  })

  it('reads what was typed after the command as its argument', () => {
    expect(switchArgumentQuery('switch co')).toBe('co')
    expect(switchArgumentQuery('switch ')).toBe('')
    expect(switchArgumentQuery('switch')).toBeNull()
    expect(switchArgumentQuery('switcher co')).toBeNull()
    expect(switchArgumentQuery('model co')).toBeNull()
  })

  it('lists /switch rows for the harnesses a switch can reach, with what each starts on', () => {
    const rows = switchSuggestions(harnesses, '')
    expect(rows.map((suggestion) => suggestion.label)).toEqual(['/switch codex', '/switch pi'])
    expect(rows[0]).toMatchObject({ source: 'switch', agent: 'codex', detail: 'gpt-6 · high' })
    expect(rows[1]?.detail).toBeUndefined()
  })

  it('narrows by agent id or name and says when a harness resumes here', () => {
    expect(switchSuggestions(harnesses, 'co').map((suggestion) => suggestion.label)).toEqual([
      '/switch codex'
    ])
    expect(switchSuggestions(harnesses, 'CODEX')).toHaveLength(1)
    const resumed = switchSuggestions([row({ usedHere: true })], 'co')
    expect(resumed[0]?.detail).toBe('last used in this chat')
  })

  it('offers nothing for a harness the host cannot run', () => {
    expect(switchSuggestions(harnesses, 'omp')).toEqual([])
  })
})

const catalogRow = (
  name: string,
  overrides: Partial<AgentSessionSlashCommand> = {}
): AgentSessionSlashCommand => ({
  name,
  kind: 'skill',
  description: `${name} description`,
  path: `/skills/${name}/SKILL.md`,
  source: { kind: 'personal', label: 'Personal' },
  ...overrides
})

describe('composerCommandsFor with a unified catalog', () => {
  const sessionCommands: AgentSessionSlashCommand[] = [
    catalogRow('pdf', { pickToUse: true }),
    catalogRow('review', { clash: { paths: ['/a/review/SKILL.md', '/b/review/SKILL.md'] } }),
    catalogRow('deploy-check', { pending: 'added' })
  ]

  it('keeps the catalog fields when the host merges the catalog', () => {
    const commands = composerCommandsFor({ sessionCommands, sharedSkills: true })
    expect(commands.find((command) => command.name === 'pdf')).toMatchObject({
      path: '/skills/pdf/SKILL.md',
      source: { kind: 'personal', label: 'Personal' },
      pickToUse: true
    })
    expect(commands.find((command) => command.name === 'review')?.clash?.paths).toHaveLength(2)
  })

  it('drops them for a host that does not, so the rows stay plain commands', () => {
    const commands = composerCommandsFor({ sessionCommands })
    expect(commands.every((command) => command.source === undefined)).toBe(true)
    expect(commands.every((command) => command.path === undefined)).toBe(true)
  })
})

describe('slashSuggestions for catalog skills', () => {
  const commands = composerCommandsFor({
    sessionCommands: [
      { name: 'compact', kind: 'command', description: 'Free up context' },
      catalogRow('pdf'),
      catalogRow('release', { source: { kind: 'project', label: 'Project' } }),
      catalogRow('deploy-check', { pending: 'added' }),
      catalogRow('old-skill', { pending: 'removed' })
    ],
    sharedSkills: true
  })

  it('lists commands in their own group before the skills', () => {
    expect(slashSuggestions(commands, '', new Set()).map((row) => [row.group, row.label])).toEqual([
      ['Commands', '/compact'],
      ['Skills', '/pdf'],
      ['Skills', '/release'],
      ['Skills', '/old-skill']
    ])
  })

  it('makes a skill row that picks by its file and carries its source tag', () => {
    const row = slashSuggestions(commands, 'release', new Set())[0]
    expect(row).toMatchObject({
      source: 'skill',
      name: 'release',
      path: '/skills/release/SKILL.md',
      skillSource: { kind: 'project', label: 'Project' }
    })
  })

  it('leaves a skill that only arrives at the next start out of the rows', () => {
    expect(slashSuggestions(commands, 'deploy', new Set())).toEqual([])
  })

  it('keeps a skill that leaves at the next start, since this run still loads it', () => {
    expect(slashSuggestions(commands, 'old', new Set()).map((row) => row.label)).toEqual([
      '/old-skill'
    ])
  })

  it('keeps today’s agent row for a skill the host did not merge', () => {
    const plain = composerCommandsFor({ sessionCommands: [{ name: 'pdf', kind: 'skill' }] })
    expect(slashSuggestions(plain, '', new Set())[0]).toMatchObject({
      source: 'agent',
      name: 'pdf',
      tag: 'sent'
    })
  })
})

describe('skillMenuNotes', () => {
  const rows = (sessionCommands: AgentSessionSlashCommand[]) => {
    const commands = composerCommandsFor({ sessionCommands, sharedSkills: true })
    return { commands, items: slashSuggestions(commands, '', new Set()) }
  }

  it('says nothing when every skill is plain', () => {
    const { commands, items } = rows([catalogRow('pdf')])
    expect(skillMenuNotes(commands, items)).toBeNull()
  })

  it('flags a clash and a pick-to-use row', () => {
    const { commands, items } = rows([
      catalogRow('pdf', { pickToUse: true }),
      catalogRow('review', { clash: { paths: ['/a', '/b'] } })
    ])
    expect(skillMenuNotes(commands, items)).toMatchObject({ pickToUse: true, clash: true })
  })

  it('tells a version-gated pick-to-use row from an engine that never loads skills', () => {
    const plain = rows([catalogRow('pdf', { pickToUse: true })])
    expect(skillMenuNotes(plain.commands, plain.items)?.pickToUseReason).toBe('engine')
    const gated = rows([catalogRow('pdf', { pickToUse: true, pickToUseReason: 'cli-version' })])
    expect(skillMenuNotes(gated.commands, gated.items)?.pickToUseReason).toBe('cli-version')
  })

  it('names the skills that arrive and leave at the next start', () => {
    const { commands, items } = rows([
      catalogRow('pdf', { pending: 'removed' }),
      catalogRow('deploy-check', { pending: 'added' })
    ])
    expect(skillMenuNotes(commands, items)).toMatchObject({
      pendingAdded: ['deploy-check'],
      pendingRemoved: ['pdf']
    })
  })

  it('says nothing when no skill row is showing', () => {
    const { commands } = rows([catalogRow('pdf', { pickToUse: true })])
    expect(skillMenuNotes(commands, slashSuggestions(commands, 'zzz', new Set()))).toBeNull()
  })
})

describe('skillPicksIn', () => {
  const commands = composerCommandsFor({
    sessionCommands: [
      catalogRow('pdf'),
      catalogRow('release'),
      catalogRow('deploy-check', { pending: 'added' }),
      { name: 'compact', kind: 'command' }
    ],
    sharedSkills: true
  })

  it('refs each catalog skill the draft names, once per file', () => {
    expect(skillPicksIn('/pdf merge these, then /release and /pdf again', commands)).toEqual([
      { name: 'pdf', path: '/skills/pdf/SKILL.md' },
      { name: 'release', path: '/skills/release/SKILL.md' }
    ])
  })

  it('ignores commands, unknown names and a skill that is not loaded yet', () => {
    expect(skillPicksIn('/compact /nope /deploy-check x', commands)).toEqual([])
  })

  it('refs nothing for a draft that names no skill', () => {
    expect(skillPicksIn('merge the pdf files', commands)).toEqual([])
  })
})
