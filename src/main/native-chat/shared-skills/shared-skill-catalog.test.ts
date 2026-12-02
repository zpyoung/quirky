import { describe, expect, it } from 'vitest'
import type { AgentSessionSlashCommand } from '../../../shared/agent-session-wire'
import type {
  NativeChatSkillEngine,
  SharedSkill,
  SharedSkillEngineView,
  SharedSkillLaunch,
  SharedSkillState,
  SharedSkillViewEntry
} from '../../../shared/native-chat-shared-skills'
import {
  findSharedSkillEntryByPath,
  mergeSharedSkillCatalog,
  projectSharedSkillCatalog,
  sharedSkillBundleLinkPaths,
  sharedSkillRowPath
} from './shared-skill-catalog'

const PERSONAL = { kind: 'personal', label: 'Personal' } as const

function entry(
  name: string,
  over: {
    state?: SharedSkillState
    engineName?: string
    enginePath?: string
    hash?: string
    copies?: string[]
    clash?: string[]
  } = {}
): SharedSkillViewEntry {
  const file = `/skills/${name}/SKILL.md`
  const skill: SharedSkill = {
    key: `key:${name}`,
    displayName: name,
    frontmatterName: name,
    description: `${name} description`,
    source: PERSONAL,
    directoryPath: `/skills/${name}`,
    skillFilePath: file,
    copies: over.copies ?? [file],
    contentHash: over.hash ?? `hash:${name}`,
    shared: true
  }
  return {
    skill,
    state: over.state ?? 'delivered',
    engineName: over.engineName ?? name,
    ...(over.enginePath ? { enginePath: over.enginePath } : {}),
    ...(over.clash ? { clash: { paths: over.clash } } : {})
  }
}

function viewOf(
  engine: NativeChatSkillEngine,
  entries: SharedSkillViewEntry[]
): SharedSkillEngineView {
  return { engine, channel: 'claude', entries }
}

function launchOf(view: SharedSkillEngineView): SharedSkillLaunch {
  return {
    view,
    bundle: null,
    snapshot: {
      builtAt: 1,
      entries: view.entries.map(({ skill, state }) => ({
        key: skill.key,
        contentHash: skill.contentHash,
        state
      }))
    },
    deliveryRefused: false
  }
}

const compact: AgentSessionSlashCommand = { name: 'compact', kind: 'command' }

describe('mergeSharedSkillCatalog', () => {
  it('returns the engine list itself when the chat has no launch', () => {
    const commands = [compact]
    expect(mergeSharedSkillCatalog(commands, undefined)).toBe(commands)
    expect(mergeSharedSkillCatalog(null, undefined)).toBeNull()
  })

  it.each([
    ['skill', { name: 'review', kind: 'skill' as const }],
    ['command', { name: 'review', kind: 'command' as const }],
    ['unclassified', { name: 'review', kind: 'command' as const, kindUnspecified: true as const }]
  ])('replaces an engine row of kind %s with the unified row, by name', (_label, row) => {
    const launch = launchOf(viewOf('claude', [entry('review', { state: 'native' })]))
    const merged = mergeSharedSkillCatalog([compact, row], launch)
    expect(merged).toEqual([
      compact,
      {
        name: 'review',
        kind: 'skill',
        description: 'review description',
        path: '/skills/review/SKILL.md',
        source: PERSONAL
      }
    ])
  })

  it('matches by the engine name, not the display name, and keeps the row once', () => {
    const launch = launchOf(viewOf('pi', [entry('tidy', { engineName: 'skill:tidy' })]))
    const merged = mergeSharedSkillCatalog(
      [
        { name: 'skill:tidy', kind: 'skill' },
        { name: 'skill:tidy', kind: 'skill' }
      ],
      launch
    )
    expect(merged?.map((row) => row.name)).toEqual(['tidy'])
  })

  it('matches Codex rows by path: the engine path or any copy', () => {
    const launch = launchOf(
      viewOf('codex', [
        entry('deploy', {
          enginePath: '/private/skills/deploy/SKILL.md',
          copies: ['/skills/deploy/SKILL.md', '/other/deploy/SKILL.md']
        })
      ])
    )
    const merged = mergeSharedSkillCatalog(
      [
        { name: 'deploy', kind: 'skill', path: '/other/deploy/SKILL.md' },
        { name: 'deploy', kind: 'skill', path: '/unrelated/deploy/SKILL.md' }
      ],
      launch
    )
    expect(merged).toEqual([
      { name: 'deploy', kind: 'skill', path: '/unrelated/deploy/SKILL.md' },
      expect.objectContaining({ name: 'deploy', path: '/private/skills/deploy/SKILL.md' })
    ])
  })

  it('lists view skills the engine did not report, pick-to-use ones marked, by display name', () => {
    const launch = launchOf(
      viewOf('claude', [
        entry('zeta', { state: 'pickToUse' }),
        entry('alpha', { clash: ['/a', '/b'] })
      ])
    )
    const merged = mergeSharedSkillCatalog(null, launch)
    expect(merged?.map((row) => row.name)).toEqual(['alpha', 'zeta'])
    expect(merged?.[0]?.clash).toEqual({ paths: ['/a', '/b'] })
    expect(merged?.[1]?.pickToUse).toBe(true)
    expect(merged?.[0]).not.toHaveProperty('pickToUse')
  })

  it('says why a pick-to-use row cannot be loaded, an engine that never does unless told otherwise', () => {
    const view = viewOf('claude', [entry('zeta', { state: 'pickToUse' })])
    expect(mergeSharedSkillCatalog(null, launchOf(view))?.[0]?.pickToUseReason).toBe('engine')
    expect(
      mergeSharedSkillCatalog(null, launchOf({ ...view, pickToUseReason: 'cli-version' }))?.[0]
        ?.pickToUseReason
    ).toBe('cli-version')
    const plain = mergeSharedSkillCatalog(null, launchOf(viewOf('claude', [entry('alpha')])))
    expect(plain?.[0]).not.toHaveProperty('pickToUseReason')
  })

  it('stays unavailable when there is nothing to list', () => {
    expect(mergeSharedSkillCatalog(null, launchOf(viewOf('claude', [])))).toBeNull()
  })

  it('marks skills added and removed since the launch against a fresh view', () => {
    const launched = launchOf(viewOf('claude', [entry('kept'), entry('gone'), entry('edited')]))
    const fresh = viewOf('claude', [
      entry('kept'),
      entry('edited', { hash: 'new' }),
      entry('arrived')
    ])
    const merged = mergeSharedSkillCatalog([], launched, fresh)
    const pending = Object.fromEntries((merged ?? []).map((row) => [row.name, row.pending]))
    expect(pending).toEqual({
      arrived: 'added',
      edited: 'removed',
      gone: 'removed',
      kept: undefined
    })
  })

  it('marks nothing pending when the fresh view matches the launch', () => {
    const launch = launchOf(viewOf('claude', [entry('kept')]))
    const merged = mergeSharedSkillCatalog([], launch, viewOf('claude', [entry('kept')]))
    expect(merged?.some((row) => row.pending)).toBe(false)
  })

  it('returns the same array while the inputs are the same objects', () => {
    const commands = [compact]
    const launch = launchOf(viewOf('claude', [entry('review')]))
    const fresh = viewOf('claude', [entry('review')])
    const first = mergeSharedSkillCatalog(commands, launch, fresh)
    expect(mergeSharedSkillCatalog(commands, launch, fresh)).toBe(first)
    expect(mergeSharedSkillCatalog(commands, launch)).not.toBe(first)
    expect(mergeSharedSkillCatalog(commands, { ...launch })).not.toBe(first)
  })

  it('keeps the engine argument hint on the unified row', () => {
    const launch = launchOf(viewOf('claude', [entry('review')]))
    const merged = mergeSharedSkillCatalog(
      [{ name: 'review', kind: 'skill', argumentHint: '<pr>' }],
      launch
    )
    expect(merged?.[0]?.argumentHint).toBe('<pr>')
  })
})

describe('projectSharedSkillCatalog', () => {
  const launched = launchOf(viewOf('claude', [entry('kept'), entry('gone')]))
  const fresh = viewOf('claude', [entry('kept'), entry('arrived')])
  const merged = mergeSharedSkillCatalog([compact], launched, fresh)

  it('hands a client that declares the catalog every row', () => {
    expect(projectSharedSkillCatalog(merged, true)).toBe(merged)
  })

  it('drops added rows and the marker on removed rows for an older client', () => {
    const projected = projectSharedSkillCatalog(merged, false)
    expect(projected?.map((row) => row.name)).toEqual(['compact', 'gone', 'kept'])
    expect(projected?.some((row) => row.pending)).toBe(false)
  })

  it('returns the same array for the same input, and the input when nothing is pending', () => {
    expect(projectSharedSkillCatalog(merged, false)).toBe(projectSharedSkillCatalog(merged, false))
    const plain = [compact]
    expect(projectSharedSkillCatalog(plain, false)).toBe(plain)
    expect(projectSharedSkillCatalog(null, false)).toBeNull()
  })
})

describe('view lookups', () => {
  it('finds an entry by any of its paths and names the row path Codex loaded', () => {
    const codex = entry('deploy', {
      enginePath: '/private/deploy/SKILL.md',
      copies: ['/skills/deploy/SKILL.md', '/b/deploy/SKILL.md']
    })
    const view = viewOf('codex', [codex])
    expect(findSharedSkillEntryByPath(view, '/b/deploy/SKILL.md')).toBe(codex)
    expect(findSharedSkillEntryByPath(view, '/private/deploy/SKILL.md')).toBe(codex)
    expect(findSharedSkillEntryByPath(view, '/nope/SKILL.md')).toBeUndefined()
    expect(sharedSkillRowPath(view, codex)).toBe('/private/deploy/SKILL.md')
    expect(sharedSkillRowPath(viewOf('claude', [codex]), codex)).toBe('/skills/deploy/SKILL.md')
  })
})

describe('sharedSkillBundleLinkPaths for Quirky skills', () => {
  it('names the links in the Quirky skills folder and plugin, only when the bundle has them', () => {
    const quirky = entry('quirky-chat-visuals')
    quirky.skill.source = { kind: 'quirky', label: 'Quirky' }
    quirky.skill.directoryPath = '/app/native-chat-visuals/skills/quirky-chat-visuals'
    const bundle = {
      root: '/b',
      skillRoot: '/b/roots',
      claudeAddDir: '/b/claude',
      claudePluginDirs: [],
      pluginDir: '/b/plugin'
    }
    expect(sharedSkillBundleLinkPaths({ bundle }, quirky)).toEqual([])
    expect(
      sharedSkillBundleLinkPaths(
        {
          bundle: {
            ...bundle,
            quirky: { skillRoot: '/b/quirky-roots', pluginDir: '/b/quirky-plugin' }
          }
        },
        quirky
      )
    ).toEqual([
      '/b/quirky-roots/quirky-chat-visuals/SKILL.md',
      '/b/quirky-plugin/skills/quirky-chat-visuals/SKILL.md'
    ])
  })
})
