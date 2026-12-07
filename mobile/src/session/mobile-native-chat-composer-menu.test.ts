import { describe, expect, it } from 'vitest'
import type { AgentSessionSlashCommand } from '../../../src/shared/agent-session-wire'
import type { ConsultRosterPeer } from '../../../src/shared/rpc-contract/consult-params'
import {
  draftAfterSkillEdit,
  narrowedMenuItems,
  leadingSkillToken,
  mobileComposerMenuNotes,
  mobileComposerPeerItems,
  mobileComposerSkillTokens,
  mobileComposerSlashItems,
  mobileSkillRowMarkers,
  pendingSkillChangesNote
} from './mobile-native-chat-composer-menu'

const reported = [
  { name: 'compact', kind: 'command' as const, description: 'Compact the chat' },
  { name: 'review-pr', kind: 'skill' as const, description: 'Review a pull request' },
  { name: 'research', kind: 'skill' as const }
]

describe('mobileComposerSlashItems', () => {
  it("offers the host's commands, then the session's own and its skills with their descriptions", () => {
    const items = mobileComposerSlashItems({
      agent: 'claude',
      structured: { reported, conversationCommands: ['clear', 'compact'] },
      query: ''
    })
    // The host answers /compact itself, so its row stands in for the session's.
    expect(items.map((item) => [item.kind, item.token, item.description ?? null])).toEqual([
      ['command', '/model', 'Choose the model'],
      ['command', '/effort', 'Choose reasoning effort'],
      ['command', '/clear', 'Clear conversation context'],
      ['command', '/compact', 'Compact conversation context'],
      ['skill', '/research', null],
      ['skill', '/review-pr', 'Review a pull request']
    ])
  })

  it('offers /debate only where the host serves consults (SC-36)', () => {
    const tokens = (consult: boolean) =>
      mobileComposerSlashItems({
        agent: 'claude',
        structured: { reported, conversationCommands: ['clear', 'compact'], consult },
        query: 'deb'
      }).map((item) => item.token)

    expect(tokens(true)).toEqual(['/debate'])
    expect(tokens(false)).toEqual([])
  })

  it('narrows by the typed query across both groups', () => {
    const items = mobileComposerSlashItems({
      agent: 'claude',
      structured: { reported, conversationCommands: [] },
      query: 'rev'
    })
    expect(items.map((item) => item.token)).toEqual(['/review-pr'])
  })

  it('names skills the way the agent invokes them', () => {
    const items = mobileComposerSlashItems({
      agent: 'codex',
      structured: { reported, conversationCommands: [] },
      query: 'review'
    })
    expect(items.map((item) => item.token)).toEqual(['$review-pr'])
  })

  it('falls back to the host commands, with no skills, before the session reports', () => {
    const items = mobileComposerSlashItems({
      agent: 'claude',
      structured: { reported: undefined, conversationCommands: ['compact'] },
      query: ''
    })
    expect(items.some((item) => item.token === '/compact')).toBe(true)
    expect(items.some((item) => item.kind === 'skill')).toBe(false)
  })

  it('keeps a terminal-backed chat on its curated commands', () => {
    const items = mobileComposerSlashItems({ agent: 'claude', structured: undefined, query: '' })
    expect(items.length).toBeGreaterThan(0)
    expect(items.every((item) => item.kind === 'command')).toBe(true)
  })
})

describe('the unified skill catalog', () => {
  const unified: AgentSessionSlashCommand[] = [
    {
      name: 'quirk:brainstorming',
      kind: 'skill',
      description: 'Explore intent and design before building',
      path: '/plugins/quirk/skills/brainstorming/SKILL.md',
      source: { kind: 'plugin', label: 'quirk' }
    },
    {
      name: 'review',
      kind: 'skill',
      path: '/home/.claude/skills/review/SKILL.md',
      source: { kind: 'personal', label: 'Personal' },
      clash: {
        paths: ['/home/.claude/skills/review/SKILL.md', '/home/.agents/skills/review/SKILL.md']
      }
    },
    {
      name: 'pdf',
      kind: 'skill',
      path: '/home/.claude/skills/pdf/SKILL.md',
      source: { kind: 'personal', label: 'Personal' },
      pickToUse: true,
      pending: 'removed'
    },
    {
      name: 'deploy-check',
      kind: 'skill',
      path: '/repo/.agents/skills/deploy-check/SKILL.md',
      source: { kind: 'project', label: 'Project' },
      pending: 'added'
    }
  ]
  const structured = { reported: unified, conversationCommands: [], sharedSkills: true }

  function skillRows(agent: string) {
    return mobileComposerSlashItems({ agent, structured, query: '' }).flatMap((item) =>
      item.kind === 'skill' ? [item] : []
    )
  }

  it('names every skill /name on every engine once the host merges the catalog', () => {
    for (const agent of ['codex', 'claude', 'pi']) {
      expect(skillRows(agent).map((row) => row.token)).toEqual([
        '/pdf',
        '/quirk:brainstorming',
        '/review'
      ])
    }
  })

  it('keeps the engine sigil on a host that does not merge the catalog', () => {
    const items = mobileComposerSlashItems({
      agent: 'codex',
      structured: { ...structured, sharedSkills: false },
      query: ''
    })
    expect(items.flatMap((item) => (item.kind === 'skill' ? [item.token] : []))).toEqual([
      '$pdf',
      '$quirk:brainstorming',
      '$review'
    ])
  })

  it('carries each row as the host sent it and withholds a skill that only arrives at the next start', () => {
    const rows = skillRows('codex')
    expect(rows.map((row) => row.name)).not.toContain('deploy-check')
    expect(rows.find((row) => row.name === 'quirk:brainstorming')).toMatchObject({
      path: '/plugins/quirk/skills/brainstorming/SKILL.md',
      source: { kind: 'plugin', label: 'quirk' },
      sources: []
    })
    expect(rows.find((row) => row.name === 'review')?.clash?.paths).toHaveLength(2)
    expect(rows.find((row) => row.name === 'pdf')?.pickToUse).toBe(true)
  })

  it('does not split or relocate rows that share a name with a reported one', () => {
    const twins: AgentSessionSlashCommand[] = [
      { ...unified[0]!, name: 'same', path: '/a/SKILL.md' },
      { ...unified[0]!, name: 'same', path: '/b/SKILL.md' }
    ]
    const rows = mobileComposerSlashItems({
      agent: 'claude',
      structured: { reported: twins, conversationCommands: [], sharedSkills: true },
      query: ''
    }).flatMap((item) => (item.kind === 'skill' ? [item] : []))
    expect(rows.every((row) => row.location === undefined)).toBe(true)
  })

  it('words the source tag, the clash marker with its paths, and the pick to use marker', () => {
    const rows = skillRows('codex')
    expect(mobileSkillRowMarkers(rows.find((row) => row.name === 'quirk:brainstorming')!)).toEqual({
      sourceLabel: 'quirk',
      clashLabel: null,
      clashPaths: [],
      pickToUse: false
    })
    expect(mobileSkillRowMarkers(rows.find((row) => row.name === 'review')!)).toMatchObject({
      clashLabel: "2 copies · this engine's runs",
      clashPaths: ['/home/.claude/skills/review/SKILL.md', '/home/.agents/skills/review/SKILL.md']
    })
    expect(mobileSkillRowMarkers(rows.find((row) => row.name === 'pdf')!).pickToUse).toBe(true)
  })

  it('says what pending changes apply at the next start, naming what is added and what is removed', () => {
    expect(pendingSkillChangesNote(unified)).toBe(
      "2 skill changes apply on this chat's next start: deploy-check added, pdf no longer shared."
    )
    expect(pendingSkillChangesNote([unified[2]!])).toBe(
      "1 skill change applies on this chat's next start: pdf no longer shared."
    )
    expect(pendingSkillChangesNote([unified[0]!])).toBeNull()
  })

  it('draws the pick to use note, naming the engine, only when a pick to use row shows', () => {
    const rows = mobileComposerSlashItems({ agent: 'codex', structured, query: '' })
    expect(mobileComposerMenuNotes({ agent: 'codex', structured, rows }).pickToUse).toBe(
      "Codex can't load shared skills on its own. Picking one sends the agent a pointer to its SKILL.md; the agent won't choose shared skills by itself."
    )
    const narrowed = mobileComposerSlashItems({ agent: 'codex', structured, query: 'quirk' })
    expect(mobileComposerMenuNotes({ agent: 'codex', structured, rows: narrowed })).toEqual({
      pickToUse: null,
      pending: expect.stringContaining('2 skill changes apply')
    })
  })

  it('says the engine version is too old when the host reports that reason', () => {
    const gated = {
      ...structured,
      reported: unified.map((entry) =>
        entry.pickToUse ? { ...entry, pickToUseReason: 'cli-version' as const } : entry
      )
    }
    const rows = mobileComposerSlashItems({ agent: 'codex', structured: gated, query: '' })
    expect(mobileComposerMenuNotes({ agent: 'codex', structured: gated, rows }).pickToUse).toBe(
      "This Codex version can't load shared skills. Update it to use them without picking."
    )
  })

  it('draws no notes where no skill row shows', () => {
    const rows = mobileComposerSlashItems({ agent: 'codex', structured, query: 'model' })
    expect(mobileComposerMenuNotes({ agent: 'codex', structured, rows })).toEqual({
      pickToUse: null,
      pending: null
    })
  })
})

describe('mobileComposerSkillTokens', () => {
  it('knows every skill the session loaded, though the menu draws only the first rows', () => {
    const many = Array.from({ length: 60 }, (_, index) => ({
      name: `skill-${String(index).padStart(2, '0')}`,
      kind: 'skill' as const
    }))
    const structured = { reported: many, conversationCommands: [] }
    const drawn = mobileComposerSlashItems({ agent: 'claude', structured, query: '' })
    expect(drawn.filter((item) => item.kind === 'skill')).toHaveLength(10)
    const tokens = mobileComposerSkillTokens({ agent: 'claude', structured })
    expect(tokens.size).toBe(60)
    expect(tokens.has('/skill-59')).toBe(true)
  })
})

describe('leadingSkillToken', () => {
  const skills = new Set(['/review-pr', '$review-pr'])

  it('reads a known skill followed by a space at the start of the draft', () => {
    expect(leadingSkillToken('/review-pr focus on auth', skills)).toBe('/review-pr')
    expect(leadingSkillToken('/review-pr ', skills)).toBe('/review-pr')
  })

  it('reads nothing until the token is closed, or for a command or prose', () => {
    expect(leadingSkillToken('/review-pr', skills)).toBeNull()
    expect(leadingSkillToken('/compact now', skills)).toBeNull()
    expect(leadingSkillToken(' /review-pr x', skills)).toBeNull()
  })
})

describe('draftAfterSkillEdit', () => {
  it('takes the whole skill out when a delete reaches into it', () => {
    expect(draftAfterSkillEdit('/review-pr ', '/review-pr', '/review-pr')).toBe('')
    expect(draftAfterSkillEdit('/review-pr focus', '/review-prfocus', '/review-pr')).toBe('focus')
    expect(draftAfterSkillEdit('/review-pr focus', '/review-p focus', '/review-pr')).toBe('focus')
  })

  it('keeps every other edit as typed', () => {
    expect(draftAfterSkillEdit('/review-pr focus', '/review-pr focus!', '/review-pr')).toBe(
      '/review-pr focus!'
    )
    expect(draftAfterSkillEdit('/review-pr focus', '/review-pr focu', '/review-pr')).toBe(
      '/review-pr focu'
    )
    expect(draftAfterSkillEdit('/review-pr x', '/review-pXr x', '/review-pr')).toBe('/review-pXr x')
  })
})

describe('narrowedMenuItems', () => {
  const items = mobileComposerSlashItems({
    agent: 'claude',
    structured: { reported, conversationCommands: [] },
    query: ''
  })

  it('keeps one kind when the + sheet asks for it', () => {
    expect(narrowedMenuItems(items, 'skill').every((item) => item.kind === 'skill')).toBe(true)
  })

  it('shows everything when that kind is empty, as for a chat at rest', () => {
    const commandsOnly = items.filter((item) => item.kind === 'command')
    expect(narrowedMenuItems(commandsOnly, 'skill')).toEqual(commandsOnly)
  })
})

describe('mobileComposerPeerItems', () => {
  const saved = (name: string, extra: Partial<ConsultRosterPeer> = {}): ConsultRosterPeer => ({
    key: `saved:${name}`,
    name,
    agent: 'omp',
    model: `${name}-1`,
    effort: 'high',
    color: 'peer-1',
    saved: true,
    unavailableReason: null,
    ...extra
  })
  const adHoc = (
    agent: 'claude' | 'codex' | 'omp' | 'pi',
    unavailableReason: string | null = null
  ) =>
    saved(`${agent}/`, {
      key: `ad-hoc:${agent}/`,
      agent,
      model: '',
      effort: null,
      saved: false,
      unavailableReason
    })
  const rows = (query: string, roster: ConsultRosterPeer[]) =>
    mobileComposerPeerItems({ query, roster, modelsOf: () => undefined })

  it('lists the best-matching saved peer first, then one ad hoc row per eligible harness (SC-1)', () => {
    const listed = rows('s', [
      saved('neon'),
      saved('sol'),
      adHoc('omp'),
      adHoc('claude'),
      adHoc('pi')
    ])

    expect(listed.map((row) => [row.heading, row.kind === 'peer' ? row.token : row.text])).toEqual([
      ['Saved peers', 'sol'],
      ['Saved peers', 'neon'],
      ['Ad hoc on this host', 'omp/'],
      ['Ad hoc on this host', 'claude/']
    ])
    expect(listed.filter((row) => row.kind === 'peer' && row.open).length).toBe(2)
  })

  it("marks a saved peer's row with its color and leaves the ad hoc rows without one", () => {
    const listed = rows('', [saved('sol', { color: 'peer-6' }), adHoc('omp')])
    expect(listed.map((row) => (row.kind === 'peer' ? row.color : null))).toEqual(['peer-6', null])
  })

  it('greys out a peer whose harness is not on this host, with the reason (SC-3)', () => {
    const [fable] = rows('', [
      saved('fable', { unavailableReason: "Claude Code isn't installed on this host" })
    ])

    expect(fable).toMatchObject({
      kind: 'peer',
      disabledReason: "Claude Code isn't installed on this host"
    })
  })

  it('says there are no saved peers above the ad hoc rows (SC-4)', () => {
    expect(rows('', [adHoc('codex')]).map((row) => row.kind)).toEqual(['peer-note', 'peer'])
  })

  it("lists a harness's spellable models once the query names it", () => {
    const model = (id: string, label: string) => ({ id, label, isDefault: false, efforts: [] })
    const models = [model('gpt-6', 'GPT-6'), model('bad model', 'x')]
    const listed = mobileComposerPeerItems({
      query: 'codex/gp',
      roster: [adHoc('codex')],
      modelsOf: () => models
    })

    expect(listed).toEqual([
      expect.objectContaining({ kind: 'peer', token: 'codex/gpt-6', detail: 'GPT-6', open: false })
    ])
  })
})
