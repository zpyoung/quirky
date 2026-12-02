import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type {
  NativeChatSkillEngine,
  SharedSkill,
  SharedSkillChannel,
  SharedSkillCopyOrigin,
  SharedSkillEngineHomes,
  SharedSkillInventory,
  SharedSkillSource
} from '../../../shared/native-chat-shared-skills'
import {
  sharedSkillEngineHomes,
  sharedSkillEngineView,
  staticSharedSkillChannel
} from './shared-skill-engine-view'

const HOME = '/home/me'
const WORKSPACE = '/work/app'
const HOMES: SharedSkillEngineHomes = {
  claude: join(HOME, '.claude'),
  codex: join(HOME, '.codex'),
  pi: join(HOME, '.pi', 'agent'),
  grok: join(HOME, '.grok')
}

const PERSONAL: SharedSkillSource = { kind: 'personal', label: 'Personal' }

type SkillInput = {
  dir: string
  displayName?: string
  frontmatterName?: string
  source?: SharedSkillSource
  pluginName?: string
  shared?: boolean
  hash?: string
  copies?: string[]
  nativeTo?: NativeChatSkillEngine[]
  copyOrigins?: SharedSkillCopyOrigin[]
}

function skill(input: SkillInput): SharedSkill {
  const folder = input.dir.slice(input.dir.lastIndexOf('/') + 1)
  const file = join(input.dir, 'SKILL.md')
  return {
    key: `key:${file}`,
    displayName: input.displayName ?? folder,
    frontmatterName: input.frontmatterName ?? folder,
    description: `${folder} description`,
    source: input.source ?? PERSONAL,
    ...(input.pluginName ? { pluginName: input.pluginName } : {}),
    directoryPath: input.dir,
    skillFilePath: file,
    copies: input.copies ?? [file],
    contentHash: input.hash ?? `hash:${file}`,
    shared: input.shared ?? true,
    ...(input.nativeTo ? { nativeTo: input.nativeTo } : {}),
    ...(input.copyOrigins ? { copyOrigins: input.copyOrigins } : {})
  }
}

function inventory(...skills: SharedSkill[]): SharedSkillInventory {
  return { skills, builtAt: 1 }
}

function view(
  skills: SharedSkill[],
  engine: NativeChatSkillEngine,
  channel: SharedSkillChannel = staticSharedSkillChannel(engine)
) {
  return sharedSkillEngineView(inventory(...skills), engine, channel, HOMES, WORKSPACE, HOME)
}

function entryNamed(
  result: ReturnType<typeof view>,
  displayName: string
): ReturnType<typeof view>['entries'][number] | undefined {
  return result.entries.find((entry) => entry.skill.displayName === displayName)
}

const agentsPdf = skill({ dir: join(HOME, '.agents', 'skills', 'pdf') })
const claudeNotes = skill({ dir: join(HOMES.claude, 'skills', 'notes') })
const codexDeploy = skill({ dir: join(HOMES.codex, 'skills', 'deploy') })
const quirkyVisuals = skill({
  dir: '/app/resources/native-chat-visuals/skills/quirky-chat-visuals',
  source: { kind: 'quirky', label: 'Quirky' }
})

describe('native entries', () => {
  it('marks a skill under the engine own roots native and ignores its share switch', () => {
    const unshared = skill({ dir: join(HOMES.claude, 'skills', 'private'), shared: false })

    const result = view([claudeNotes, unshared, agentsPdf], 'claude')

    expect(entryNamed(result, 'notes')).toMatchObject({
      state: 'native',
      nativePath: join(claudeNotes.directoryPath, 'SKILL.md')
    })
    expect(entryNamed(result, 'private')?.state).toBe('native')
    expect(entryNamed(result, 'pdf')?.state).toBe('delivered')
  })

  it('leaves out a skill that is switched off and not native to the engine', () => {
    const unshared = skill({ dir: join(HOMES.claude, 'skills', 'private'), shared: false })

    const result = view([unshared], 'codex')

    expect(result.entries).toEqual([])
  })

  it('trusts the inventory about a skill the engine reaches through a symlinked folder', () => {
    const linked = skill({
      dir: join(HOME, '.agents', 'skills', 'pdf'),
      nativeTo: ['claude', 'codex']
    })

    expect(entryNamed(view([linked], 'claude'), 'pdf')?.state).toBe('native')
    expect(entryNamed(view([linked], 'grok'), 'pdf')?.state).toBe('delivered')
  })

  it('finds a native copy among identical copies by path', () => {
    const merged = skill({
      dir: join(HOME, '.agents', 'skills', 'pdf'),
      copies: [
        join(HOME, '.agents', 'skills', 'pdf', 'SKILL.md'),
        join(HOMES.claude, 'skills', 'pdf', 'SKILL.md')
      ]
    })

    expect(entryNamed(view([merged], 'claude'), 'pdf')).toMatchObject({
      state: 'native',
      nativePath: join(HOMES.claude, 'skills', 'pdf', 'SKILL.md')
    })
  })

  it('counts workspace folders as native only for the engines that read them', () => {
    const workspaceSkill = skill({
      dir: join(WORKSPACE, '.opencode', 'skills', 'release'),
      source: { kind: 'project', label: 'Project' }
    })

    expect(entryNamed(view([workspaceSkill], 'opencode'), 'release')?.state).toBe('native')
    expect(entryNamed(view([workspaceSkill], 'codex'), 'release')?.state).toBe('delivered')
  })

  it('reads an inventory without nativeTo: Claude plugins are native to Claude, Codex cache to Codex', () => {
    const claudePlugin = skill({
      dir: join(HOMES.claude, 'plugins', 'cache', 'm', 'tools', '1', 'skills', 'lint'),
      displayName: 'tools:lint',
      pluginName: 'tools',
      source: { kind: 'plugin', label: 'tools' }
    })
    const codexPlugin = skill({
      dir: join(HOMES.codex, 'plugins', 'cache', 'm', 'review', '1', 'skills', 'audit'),
      displayName: 'review:audit',
      pluginName: 'review',
      source: { kind: 'plugin', label: 'review' }
    })

    const claude = view([claudePlugin, codexPlugin], 'claude')
    const codex = view([claudePlugin, codexPlugin], 'codex')

    expect(entryNamed(claude, 'tools:lint')?.state).toBe('native')
    expect(entryNamed(claude, 'review:audit')?.state).toBe('delivered')
    expect(entryNamed(codex, 'review:audit')?.state).toBe('native')
    expect(entryNamed(codex, 'tools:lint')?.state).toBe('delivered')
  })
})

describe('native identity of a merged skill', () => {
  const agentsDir = join(HOME, '.agents', 'skills', 'pdf')
  const pluginDir = join(HOMES.claude, 'plugins', 'cache', 'm', 'tools', '1', 'skills', 'pdf')
  const agentsFile = join(agentsDir, 'SKILL.md')
  const pluginFile = join(pluginDir, 'SKILL.md')

  it('names a skill Claude loads through a plugin copy after that plugin and copy', () => {
    const merged = skill({
      dir: agentsDir,
      copies: [agentsFile, pluginFile],
      nativeTo: ['claude', 'codex'],
      copyOrigins: [
        { path: agentsFile, loadPath: agentsFile, source: PERSONAL, rootPath: dirname(agentsDir) },
        {
          path: pluginFile,
          loadPath: pluginFile,
          source: { kind: 'plugin', label: 'tools' },
          pluginName: 'tools',
          rootPath: dirname(pluginDir),
          pluginHost: 'claude'
        }
      ]
    })

    const claude = entryNamed(view([merged], 'claude'), 'pdf')
    const codex = entryNamed(view([merged], 'codex'), 'pdf')

    expect(claude).toMatchObject({
      state: 'native',
      engineName: 'tools:pdf',
      nativePath: pluginFile
    })
    expect(codex).toMatchObject({ state: 'native', engineName: 'pdf', nativePath: agentsFile })
    expect(claude?.skill.displayName).toBe('pdf')
    expect(claude?.skill.skillFilePath).toBe(agentsFile)
  })

  it('names a skill after the folder Claude sees when a symlink renamed it', () => {
    const renamed = join(HOMES.claude, 'skills', 'pdf-tool')
    const merged = skill({
      dir: agentsDir,
      nativeTo: ['claude', 'codex'],
      copyOrigins: [
        { path: agentsFile, loadPath: agentsFile, source: PERSONAL, rootPath: dirname(agentsDir) },
        {
          path: agentsFile,
          loadPath: join(renamed, 'SKILL.md'),
          source: PERSONAL,
          rootPath: dirname(renamed)
        }
      ]
    })

    expect(entryNamed(view([merged], 'claude'), 'pdf')).toMatchObject({
      state: 'native',
      engineName: 'pdf-tool'
    })
    expect(entryNamed(view([merged], 'codex'), 'pdf')).toMatchObject({ engineName: 'pdf' })
  })

  it('counts only the plugin the native copy belongs to when reserving Claude namespaces', () => {
    const merged = skill({
      dir: agentsDir,
      copyOrigins: [
        { path: agentsFile, loadPath: agentsFile, source: PERSONAL, rootPath: dirname(agentsDir) },
        {
          path: pluginFile,
          loadPath: pluginFile,
          source: { kind: 'plugin', label: 'tools' },
          pluginName: 'tools',
          rootPath: dirname(pluginDir),
          pluginHost: 'claude'
        }
      ]
    })
    const delivered = skill({
      dir: '/elsewhere/tools-cache/lint',
      displayName: 'tools:lint',
      source: { kind: 'plugin', label: 'tools' },
      pluginName: 'tools',
      nativeTo: []
    })

    expect(entryNamed(view([merged, delivered], 'claude'), 'tools:lint')?.state).toBe('pickToUse')
  })
})

describe('delivered and pick-to-use entries', () => {
  it('delivers a shared non-native skill when the channel exists', () => {
    expect(entryNamed(view([agentsPdf], 'grok'), 'pdf')?.state).toBe('delivered')
  })

  it('makes every non-native skill pick-to-use when the engine has no channel', () => {
    const result = view([agentsPdf, claudeNotes], 'antigravity')

    expect(result.channel).toBe('none')
    expect(result.entries.map((entry) => [entry.skill.displayName, entry.state])).toEqual([
      ['notes', 'pickToUse'],
      ['pdf', 'pickToUse']
    ])
    expect(result.entries.every((entry) => entry.linkName === undefined)).toBe(true)
  })

  it('keeps native skills native when the channel is none', () => {
    const result = view([claudeNotes], 'claude', 'none')

    expect(entryNamed(result, 'notes')?.state).toBe('native')
  })

  it('gives every Quirky skill the state of the channel and no link name', () => {
    expect(entryNamed(view([quirkyVisuals], 'pi'), 'quirky-chat-visuals')).toMatchObject({
      state: 'delivered'
    })
    expect(entryNamed(view([quirkyVisuals], 'pi'), 'quirky-chat-visuals')?.linkName).toBeUndefined()
    expect(entryNamed(view([quirkyVisuals], 'antigravity'), 'quirky-chat-visuals')?.state).toBe(
      'pickToUse'
    )
  })

  it('names bundle links after the display name, with colons as double dashes', () => {
    const plugin = skill({
      dir: join(HOMES.codex, 'plugins', 'cache', 'm', 'review', '1', 'skills', 'audit'),
      displayName: 'review:audit',
      pluginName: 'review',
      source: { kind: 'plugin', label: 'review' },
      nativeTo: ['codex']
    })

    expect(entryNamed(view([plugin], 'pi'), 'review:audit')?.linkName).toBe('review--audit')
  })

  it('numbers a link name another skill already took', () => {
    const colon = skill({ dir: '/a/skills/one', displayName: 'a:b' })
    const dashes = skill({ dir: '/b/skills/two', displayName: 'a--b' })

    const names = view([colon, dashes], 'pi').entries.map((entry) => entry.linkName)

    expect([...names].sort()).toEqual(['a--b', 'a--b-2'])
  })

  it('never lets a display name become a path escape', () => {
    const odd = skill({ dir: '/a/skills/odd', displayName: '../../etc' })

    expect(entryNamed(view([odd], 'pi'), '../../etc')?.linkName).toBe('..-..-etc')
  })
})

describe('clashes', () => {
  const claudeReview = skill({ dir: join(HOMES.claude, 'skills', 'review'), hash: 'claude' })
  const agentsReview = skill({ dir: join(HOME, '.agents', 'skills', 'review'), hash: 'agents' })

  it('lets each engine run its own copy and marks the winner with every path (SC-7)', () => {
    const inventoryInPrecedenceOrder = [agentsReview, claudeReview]
    const paths = inventoryInPrecedenceOrder.map((entry) => entry.skillFilePath)

    const claude = view(inventoryInPrecedenceOrder, 'claude')
    const codex = view(inventoryInPrecedenceOrder, 'codex')

    expect(claude.entries).toHaveLength(1)
    expect(claude.entries[0]).toMatchObject({
      state: 'native',
      skill: { skillFilePath: claudeReview.skillFilePath },
      clash: { paths }
    })
    expect(codex.entries).toHaveLength(1)
    expect(codex.entries[0]).toMatchObject({
      state: 'native',
      skill: { skillFilePath: agentsReview.skillFilePath },
      clash: { paths }
    })
  })

  it('takes the first copy by precedence when the engine has none of its own', () => {
    const result = view([agentsReview, claudeReview], 'antigravity', 'plugin-dir')

    expect(result.entries).toHaveLength(1)
    expect(result.entries[0]).toMatchObject({
      state: 'delivered',
      skill: { skillFilePath: agentsReview.skillFilePath },
      clash: { paths: [agentsReview.skillFilePath, claudeReview.skillFilePath] }
    })
  })

  it('does not count a switched-off copy that the engine does not load as a clash', () => {
    const unshared = skill({
      dir: join(HOME, '.agents', 'skills', 'review'),
      hash: 'agents',
      shared: false
    })

    const result = view([unshared, claudeReview], 'grok')

    expect(result.entries).toHaveLength(1)
    expect(result.entries[0].skill.skillFilePath).toBe(claudeReview.skillFilePath)
    expect(result.entries[0].clash).toBeUndefined()
  })

  it('shows no clash marker for a skill with a single entry', () => {
    expect(view([agentsReview], 'pi').entries[0].clash).toBeUndefined()
  })
})

describe('engine names', () => {
  const standalone = skill({
    dir: join(HOME, '.agents', 'skills', 'pdf-tools'),
    frontmatterName: 'pdf'
  })
  const codexPlugin = skill({
    dir: join(HOMES.codex, 'plugins', 'cache', 'm', 'review', '1', 'skills', 'audit-folder'),
    displayName: 'review:audit',
    frontmatterName: 'audit',
    pluginName: 'review',
    source: { kind: 'plugin', label: 'review' },
    nativeTo: ['codex']
  })
  const claudePlugin = skill({
    dir: join(HOMES.claude, 'plugins', 'cache', 'm', 'tools', '1', 'skills', 'lint-folder'),
    displayName: 'tools:lint',
    frontmatterName: 'lint',
    pluginName: 'tools',
    source: { kind: 'plugin', label: 'tools' },
    nativeTo: ['claude']
  })
  const own = skill({ dir: join(HOMES.claude, 'skills', 'notes-folder'), frontmatterName: 'notes' })
  const all = [quirkyVisuals, standalone, codexPlugin, claudePlugin, own]

  function names(engine: NativeChatSkillEngine): Record<string, string> {
    return Object.fromEntries(
      view(all, engine).entries.map((entry) => [entry.skill.displayName, entry.engineName])
    )
  }

  it('names Claude entries by folder, plugin namespace or link name', () => {
    expect(names('claude')).toEqual({
      'quirky-chat-visuals': 'quirky-native-chat:quirky-chat-visuals',
      'pdf-tools': 'pdf-tools',
      'review:audit': 'review:audit-folder',
      'tools:lint': 'tools:lint-folder',
      'notes-folder': 'notes-folder'
    })
  })

  it('names Codex entries by frontmatter name', () => {
    expect(names('codex')).toEqual({
      'quirky-chat-visuals': 'quirky-chat-visuals',
      'pdf-tools': 'pdf',
      'review:audit': 'audit',
      'tools:lint': 'lint',
      'notes-folder': 'notes'
    })
  })

  it('names pi entries skill:<frontmatter name>', () => {
    expect(names('pi')).toEqual({
      'quirky-chat-visuals': 'skill:quirky-chat-visuals',
      'pdf-tools': 'skill:pdf',
      'review:audit': 'skill:audit',
      'tools:lint': 'skill:lint',
      'notes-folder': 'skill:notes'
    })
  })

  it.each(['opencode', 'opencode2', 'grok', 'omp', 'antigravity', 'acp-other'] as const)(
    'names %s entries by frontmatter name',
    (engine) => {
      expect(names(engine)['pdf-tools']).toBe('pdf')
      expect(names(engine)['review:audit']).toBe('audit')
    }
  )

  it('gives Claude a delivered standalone skill its link name', () => {
    const entry = entryNamed(view([standalone], 'claude'), 'pdf-tools')
    expect(entry).toMatchObject({
      state: 'delivered',
      linkName: 'pdf-tools',
      engineName: 'pdf-tools'
    })
  })

  it('gives Codex the path of the copy it loads', () => {
    const merged = skill({
      dir: join(HOME, '.agents', 'skills', 'pdf'),
      copies: [
        join(HOME, '.agents', 'skills', 'pdf', 'SKILL.md'),
        join(HOMES.codex, 'skills', 'pdf', 'SKILL.md')
      ]
    })

    const codex = view([merged, standalone], 'codex')
    const claude = view([merged], 'claude')

    expect(entryNamed(codex, 'pdf')?.enginePath).toBe(
      join(HOME, '.agents', 'skills', 'pdf', 'SKILL.md')
    )
    expect(entryNamed(codex, 'pdf-tools')?.enginePath).toBe(standalone.skillFilePath)
    expect(entryNamed(claude, 'pdf')?.enginePath).toBeUndefined()
  })

  it('points Codex at the native copy when a native copy exists', () => {
    const merged = skill({
      dir: join(HOME, '.agents', 'skills', 'pdf'),
      copies: [
        join(HOMES.codex, 'skills', 'pdf', 'SKILL.md'),
        join(HOME, '.agents', 'skills', 'pdf', 'SKILL.md')
      ]
    })
    const canonicalElsewhere = { ...merged, skillFilePath: '/elsewhere/pdf/SKILL.md' }

    expect(entryNamed(view([canonicalElsewhere], 'codex'), 'pdf')?.enginePath).toBe(
      join(HOMES.codex, 'skills', 'pdf', 'SKILL.md')
    )
  })
})

describe('Claude plugin name collision', () => {
  const claudePlugin = skill({
    dir: join(HOMES.claude, 'plugins', 'cache', 'm', 'quirk', '1', 'skills', 'a'),
    displayName: 'quirk:a',
    frontmatterName: 'a',
    pluginName: 'quirk',
    source: { kind: 'plugin', label: 'quirk' },
    nativeTo: ['claude']
  })
  const codexSamePlugin = skill({
    dir: join(HOMES.codex, 'plugins', 'cache', 'm', 'quirk', '1', 'skills', 'b'),
    displayName: 'quirk:b',
    frontmatterName: 'b',
    pluginName: 'quirk',
    source: { kind: 'plugin', label: 'quirk' },
    nativeTo: ['codex']
  })
  const codexOtherPlugin = skill({
    dir: join(HOMES.codex, 'plugins', 'cache', 'm', 'other', '1', 'skills', 'c'),
    displayName: 'other:c',
    frontmatterName: 'c',
    pluginName: 'other',
    source: { kind: 'plugin', label: 'other' },
    nativeTo: ['codex']
  })

  it('makes a delivered plugin skill pick-to-use when Claude already has a plugin of that name', () => {
    const result = view([claudePlugin, codexSamePlugin, codexOtherPlugin], 'claude')

    expect(entryNamed(result, 'quirk:a')?.state).toBe('native')
    expect(entryNamed(result, 'quirk:b')?.state).toBe('pickToUse')
    expect(entryNamed(result, 'quirk:b')?.linkName).toBeUndefined()
    expect(entryNamed(result, 'other:c')).toMatchObject({
      state: 'delivered',
      engineName: 'other:c'
    })
  })

  it('applies only to Claude', () => {
    expect(entryNamed(view([claudePlugin, codexSamePlugin], 'pi'), 'quirk:a')?.state).toBe(
      'delivered'
    )
  })
})

describe('entry order', () => {
  it('lists entries by display name', () => {
    const result = view([agentsPdf, codexDeploy, claudeNotes], 'pi')

    expect(result.entries.map((entry) => entry.skill.displayName)).toEqual([
      'deploy',
      'notes',
      'pdf'
    ])
  })

  it('reports the engine and channel it was built for', () => {
    expect(view([], 'grok')).toEqual({ engine: 'grok', channel: 'plugin-dir', entries: [] })
  })
})

describe('staticSharedSkillChannel', () => {
  it.each([
    ['claude', 'claude'],
    ['codex', 'codex-roots'],
    ['pi', 'pi-skill'],
    ['opencode', 'opencode-paths'],
    ['opencode2', 'opencode-paths'],
    ['grok', 'plugin-dir'],
    ['omp', 'plugin-dir'],
    ['antigravity', 'none'],
    ['acp-other', 'none']
  ] as const)('maps %s to %s', (engine, channel) => {
    expect(staticSharedSkillChannel(engine)).toBe(channel)
  })
})

describe('sharedSkillEngineHomes', () => {
  it('falls back to each engine default folder', () => {
    expect(sharedSkillEngineHomes({ homeDir: HOME, env: {} })).toEqual({
      claude: '/home/me/.claude',
      codex: '/home/me/.codex',
      pi: '/home/me/.pi/agent',
      grok: '/home/me/.grok'
    })
  })

  it('reads the host environment for engines that have no account home', () => {
    expect(
      sharedSkillEngineHomes({
        homeDir: HOME,
        env: {
          CLAUDE_CONFIG_DIR: '/env/claude',
          CODEX_HOME: '/env/codex',
          PI_CODING_AGENT_DIR: '/env/pi',
          GROK_HOME: '/env/grok'
        }
      })
    ).toEqual({ claude: '/env/claude', codex: '/env/codex', pi: '/env/pi', grok: '/env/grok' })
  })

  it('prefers the chat account home over the environment for its own engine', () => {
    expect(
      sharedSkillEngineHomes({
        homeDir: HOME,
        accountHomes: { codex: '/accounts/work/codex' },
        env: { CODEX_HOME: '/env/codex', CLAUDE_CONFIG_DIR: '/env/claude' }
      })
    ).toMatchObject({ codex: '/accounts/work/codex', claude: '/env/claude' })
  })

  it('ignores an empty or relative environment value', () => {
    expect(
      sharedSkillEngineHomes({
        homeDir: HOME,
        env: { CLAUDE_CONFIG_DIR: '  ', CODEX_HOME: 'relative/codex' }
      })
    ).toMatchObject({ claude: '/home/me/.claude', codex: '/home/me/.codex' })
  })
})
