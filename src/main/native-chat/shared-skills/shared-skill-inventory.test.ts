import { mkdir, mkdtemp, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SharedSkill, SharedSkillEngineHomes } from '../../../shared/native-chat-shared-skills'
import { clearSkillRootScanCache } from '../../skills/discovery'
import { sharedSkillEngineView } from './shared-skill-engine-view'
import { buildSharedSkillInventory } from './shared-skill-inventory'
import { hashSkillFileWithinBudget, MAX_HASHED_SKILL_FILE_BYTES } from './shared-skill-content-hash'

type Fixture = {
  root: string
  home: string
  workspace: string
  homes: SharedSkillEngineHomes
}

const created: string[] = []

async function fixture(): Promise<Fixture> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'quirky-shared-inventory-')))
  created.push(root)
  const home = join(root, 'home')
  const workspace = join(root, 'workspace')
  await mkdir(home, { recursive: true })
  await mkdir(workspace, { recursive: true })
  return {
    root,
    home,
    workspace,
    homes: {
      claude: join(home, '.claude'),
      codex: join(home, '.codex'),
      pi: join(home, '.pi', 'agent'),
      grok: join(home, '.grok')
    }
  }
}

function skillMarkdown(name: string, body = 'Do the thing.'): string {
  return `---\nname: ${name}\ndescription: ${name} description\n---\n\n${body}\n`
}

async function writeSkill(
  skillsRoot: string,
  folder: string,
  name: string = folder,
  body?: string
): Promise<string> {
  const directory = join(skillsRoot, folder)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'SKILL.md'), skillMarkdown(name, body), 'utf8')
  return directory
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(value), 'utf8')
}

async function enableClaudePlugin(
  { homes }: Fixture,
  plugin: string,
  skills: Record<string, string>,
  enabled = true
): Promise<void> {
  const installPath = join(homes.claude, 'plugins', 'cache', 'market', plugin, '1.0.0')
  for (const [folder, name] of Object.entries(skills)) {
    await writeSkill(join(installPath, 'skills'), folder, name)
  }
  await writeJson(join(homes.claude, 'plugins', 'installed_plugins.json'), {
    version: 2,
    plugins: { [`${plugin}@market`]: [{ scope: 'user', installPath }] }
  })
  await writeJson(join(homes.claude, 'settings.json'), {
    enabledPlugins: { [`${plugin}@market`]: enabled }
  })
}

async function inventoryOf(
  { home, homes, workspace }: Fixture,
  overrides: Partial<Parameters<typeof buildSharedSkillInventory>[0]> = {}
): Promise<SharedSkill[]> {
  const inventory = await buildSharedSkillInventory({
    homeDir: home,
    workspacePath: workspace,
    homes,
    unsharedSkillPaths: [],
    quirkySkillsRoot: null,
    ...overrides
  })
  return inventory.skills
}

function named(skills: readonly SharedSkill[], displayName: string): SharedSkill | undefined {
  return skills.find((skill) => skill.displayName === displayName)
}

beforeEach(() => {
  clearSkillRootScanCache()
  vi.stubEnv('HERMES_HOME', '')
  vi.stubEnv('LOCALAPPDATA', '')
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await Promise.all(created.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('buildSharedSkillInventory sources', () => {
  it('finds home, workspace, plugin and Quirky skills and tags each by where it lives', async () => {
    const fx = await fixture()
    await writeSkill(join(fx.home, '.agents', 'skills'), 'from-agents')
    await writeSkill(join(fx.homes.claude, 'skills'), 'from-claude')
    await writeSkill(join(fx.homes.codex, 'skills'), 'from-codex')
    await writeSkill(join(fx.workspace, '.agents', 'skills'), 'from-workspace')
    await enableClaudePlugin(fx, 'tools', { lint: 'lint' })
    const quirkySkillsRoot = join(fx.root, 'quirky', 'skills')
    await writeSkill(quirkySkillsRoot, 'quirky-chat-visuals')

    const skills = await inventoryOf(fx, { quirkySkillsRoot })

    expect(skills.map((skill) => [skill.displayName, skill.source])).toEqual(
      expect.arrayContaining([
        ['from-agents', { kind: 'personal', label: 'Personal' }],
        ['from-claude', { kind: 'personal', label: 'Personal' }],
        ['from-codex', { kind: 'personal', label: 'Personal' }],
        ['from-workspace', { kind: 'project', label: 'Project' }],
        ['tools:lint', { kind: 'plugin', label: 'tools' }],
        ['quirky-chat-visuals', { kind: 'quirky', label: 'Quirky' }]
      ])
    )
    expect(skills).toHaveLength(6)
  })

  it('describes each skill from its SKILL.md', async () => {
    const fx = await fixture()
    const directory = await writeSkill(join(fx.home, '.agents', 'skills'), 'pdf-tools', 'pdf')

    const [skill] = await inventoryOf(fx)

    expect(skill).toMatchObject({
      displayName: 'pdf-tools',
      frontmatterName: 'pdf',
      description: 'pdf description',
      directoryPath: directory,
      skillFilePath: join(directory, 'SKILL.md'),
      copies: [join(directory, 'SKILL.md')],
      shared: true
    })
    expect(skill.key).toMatch(/^[0-9a-f]{16}$/)
    expect(skill.contentHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('names a plugin skill after its plugin and frontmatter name', async () => {
    const fx = await fixture()
    await enableClaudePlugin(fx, 'quirk', { 'brainstorm-folder': 'brainstorming' })

    const skill = named(await inventoryOf(fx), 'quirk:brainstorming')

    expect(skill).toMatchObject({ pluginName: 'quirk', source: { kind: 'plugin', label: 'quirk' } })
    expect(skill?.nativeTo).toContain('claude')
    expect(skill?.nativeTo).not.toContain('codex')
  })

  it('leaves out skills of a disabled Claude plugin', async () => {
    const fx = await fixture()
    await enableClaudePlugin(fx, 'quirk', { brainstorming: 'brainstorming' }, false)

    expect(await inventoryOf(fx)).toEqual([])
  })

  it('leaves out bundled .system skills', async () => {
    const fx = await fixture()
    await writeSkill(join(fx.homes.codex, 'skills', '.system'), 'built-in')
    await writeSkill(join(fx.homes.codex, 'skills'), 'mine')

    expect((await inventoryOf(fx)).map((skill) => skill.displayName)).toEqual(['mine'])
  })

  it('finds workspace skills in a plain folder with no .git', async () => {
    const fx = await fixture()
    await writeSkill(join(fx.workspace, '.agents', 'skills'), 'release')

    expect((await inventoryOf(fx))[0]).toMatchObject({
      displayName: 'release',
      source: { kind: 'project', label: 'Project' }
    })
  })

  it('scans no workspace and never the process cwd when the chat has none', async () => {
    const fx = await fixture()
    const stray = join(fx.root, 'process-cwd')
    await writeSkill(join(stray, '.agents', 'skills'), 'leaked')
    await writeSkill(join(fx.home, '.agents', 'skills'), 'personal')
    await enableClaudePlugin(fx, 'tools', { lint: 'lint' })
    vi.spyOn(process, 'cwd').mockReturnValue(stray)

    const skills = await inventoryOf(fx, { workspacePath: null })

    expect(skills.map((skill) => skill.displayName)).toEqual(['personal'])
  })

  it('skips a root that cannot be read and keeps the rest', async () => {
    const fx = await fixture()
    await mkdir(fx.homes.claude, { recursive: true })
    await writeFile(join(fx.homes.claude, 'skills'), 'a file where a folder belongs', 'utf8')
    await writeSkill(join(fx.home, '.agents', 'skills'), 'still-here')

    expect((await inventoryOf(fx)).map((skill) => skill.displayName)).toEqual(['still-here'])
  })

  it('reads the chat account homes instead of the default ones', async () => {
    const fx = await fixture()
    const accountClaude = join(fx.root, 'account', 'claude')
    const accountCodex = join(fx.root, 'account', 'codex')
    await writeSkill(join(fx.homes.claude, 'skills'), 'default-claude')
    await writeSkill(join(fx.homes.codex, 'skills'), 'default-codex')
    await writeSkill(join(accountClaude, 'skills'), 'account-claude')
    await writeSkill(join(accountCodex, 'skills'), 'account-codex')

    const skills = await inventoryOf(fx, {
      homes: { ...fx.homes, claude: accountClaude, codex: accountCodex }
    })

    expect(skills.map((skill) => skill.displayName).sort()).toEqual([
      'account-claude',
      'account-codex'
    ])
  })
})

describe('buildSharedSkillInventory Pi home', () => {
  it('scans the chat account Pi home instead of the default one', async () => {
    const fx = await fixture()
    const accountPi = join(fx.root, 'account', 'pi')
    await writeSkill(join(fx.homes.pi, 'skills'), 'default-pi')
    await writeSkill(join(accountPi, 'skills'), 'account-pi')

    const skills = await inventoryOf(fx, { homes: { ...fx.homes, pi: accountPi } })

    expect(skills.map((skill) => skill.displayName)).toEqual(['account-pi'])
    expect(skills[0].nativeTo).toContain('pi')
  })
})

describe('buildSharedSkillInventory Codex plugins', () => {
  async function codexCacheSkill(fx: Fixture, plugin: string, marketplace: string): Promise<void> {
    await writeSkill(
      join(fx.homes.codex, 'plugins', 'cache', marketplace, plugin, '1.0.0', 'skills'),
      'lint',
      'lint'
    )
  }

  it('keeps only skills of plugins config.toml enables', async () => {
    const fx = await fixture()
    await codexCacheSkill(fx, 'review', 'market')
    await codexCacheSkill(fx, 'other', 'market')
    await writeFile(
      join(fx.homes.codex, 'config.toml'),
      '[plugins."review@market"]\nenabled = true\n\n[plugins."other@market"]\nenabled = false\n',
      'utf8'
    )

    const skills = await inventoryOf(fx)

    expect(skills.map((skill) => skill.displayName)).toEqual(['review:lint'])
    expect(skills[0].nativeTo).toContain('codex')
  })

  it('matches the plugin and marketplace together', async () => {
    const fx = await fixture()
    await codexCacheSkill(fx, 'review', 'elsewhere')
    await writeFile(
      join(fx.homes.codex, 'config.toml'),
      '[plugins."review@market"]\nenabled = true\n',
      'utf8'
    )

    expect(await inventoryOf(fx)).toEqual([])
  })

  it.each([
    ['is missing', null],
    ['is malformed', '[plugins."review@market"\nenabled = true']
  ])('enables no plugin when config.toml %s', async (_label, config) => {
    const fx = await fixture()
    await codexCacheSkill(fx, 'review', 'market')
    if (config !== null) {
      await writeFile(join(fx.homes.codex, 'config.toml'), config, 'utf8')
    }

    expect(await inventoryOf(fx)).toEqual([])
  })
})

describe('buildSharedSkillInventory duplicates', () => {
  it('shows a symlinked skill folder once and marks both engines native', async () => {
    const fx = await fixture()
    const real = await writeSkill(join(fx.home, '.agents', 'skills'), 'pdf')
    await mkdir(join(fx.homes.claude, 'skills'), { recursive: true })
    await symlink(real, join(fx.homes.claude, 'skills', 'pdf'), 'dir')

    const skills = await inventoryOf(fx)

    expect(skills).toHaveLength(1)
    expect(skills[0]).toMatchObject({
      skillFilePath: join(real, 'SKILL.md'),
      copies: [join(real, 'SKILL.md')]
    })
    expect(skills[0].nativeTo).toEqual(expect.arrayContaining(['claude', 'codex']))
  })

  it('merges byte-identical copies, canonical copy first by precedence', async () => {
    const fx = await fixture()
    const claudeCopy = await writeSkill(join(fx.homes.claude, 'skills'), 'pdf')
    const agentsCopy = await writeSkill(join(fx.home, '.agents', 'skills'), 'pdf')
    const workspaceCopy = await writeSkill(join(fx.workspace, '.claude', 'skills'), 'pdf')

    const skills = await inventoryOf(fx)

    expect(skills).toHaveLength(1)
    expect(skills[0].copies).toEqual([
      join(workspaceCopy, 'SKILL.md'),
      join(agentsCopy, 'SKILL.md'),
      join(claudeCopy, 'SKILL.md')
    ])
    expect(skills[0].skillFilePath).toBe(join(workspaceCopy, 'SKILL.md'))
    expect(skills[0].source.kind).toBe('project')
  })

  it('keeps files that differ only after the first 256 KiB apart', async () => {
    const fx = await fixture()
    const prefix = 'x'.repeat(256 * 1024)
    await writeSkill(join(fx.homes.claude, 'skills'), 'big', 'big', `${prefix}\nfirst`)
    await writeSkill(join(fx.home, '.agents', 'skills'), 'big', 'big', `${prefix}\nsecond`)

    const skills = await inventoryOf(fx)

    expect(skills).toHaveLength(2)
    expect(new Set(skills.map((skill) => skill.contentHash)).size).toBe(2)
  })

  it('merges large identical copies but keeps a same-size copy with different trailing bytes', async () => {
    const fx = await fixture()
    const body = 'x'.repeat(MAX_HASHED_SKILL_FILE_BYTES + 1)
    const claude = await writeSkill(join(fx.homes.claude, 'skills'), 'huge', 'huge', `${body}a`)
    const agents = await writeSkill(join(fx.home, '.agents', 'skills'), 'huge', 'huge', `${body}a`)
    const distinct = await writeSkill(join(fx.homes.codex, 'skills'), 'huge', 'huge', `${body}b`)

    const skills = await inventoryOf(fx)

    expect(skills.map((skill) => skill.copies)).toEqual([
      [join(agents, 'SKILL.md'), join(claude, 'SKILL.md')],
      [join(distinct, 'SKILL.md')]
    ])
    expect(skills[0].description).toBe('huge description')
  })

  it('keeps copies separate when reading them would exceed the large-skill scan budget', async () => {
    const fx = await fixture()
    const name = 'over-budget'
    const claude = await writeSkill(join(fx.homes.claude, 'skills'), name)
    const agents = await writeSkill(join(fx.home, '.agents', 'skills'), name)
    const size = 32 * 1024 * 1024 + 1
    await Promise.all([claude, agents].map((dir) => truncate(join(dir, 'SKILL.md'), size)))

    const skills = await inventoryOf(fx)

    expect(skills.map((skill) => skill.copies)).toEqual([
      [join(agents, 'SKILL.md')],
      [join(claude, 'SKILL.md')]
    ])
  })

  it('stops hashing a file that grows past the budget after it was sized', async () => {
    let bytesServed = 0
    const growing = {
      read: async (buffer: Buffer, _offset: number, length: number) => {
        bytesServed += length
        buffer.fill('x', 0, length)
        return { bytesRead: length }
      }
    }
    const file = { path: '/skills/grew/SKILL.md', size: 10, mtimeMs: 1 }

    const first = await hashSkillFileWithinBudget(growing, file, 128 * 1024)
    const second = await hashSkillFileWithinBudget(growing, { ...file, mtimeMs: 2 }, 128 * 1024)

    expect(bytesServed).toBe(2 * (128 * 1024 + 1))
    expect(first).not.toBe(second)
  })

  it('records where each identical copy came from', async () => {
    const fx = await fixture()
    const agentsCopy = await writeSkill(join(fx.home, '.agents', 'skills'), 'pdf')
    await enableClaudePlugin(fx, 'tools', { pdf: 'pdf' })

    const skills = await inventoryOf(fx)

    expect(skills).toHaveLength(1)
    const pluginOrigin = skills[0].copyOrigins?.find((origin) => origin.pluginHost === 'claude')
    expect(pluginOrigin).toMatchObject({
      source: { kind: 'plugin', label: 'tools' },
      pluginName: 'tools'
    })
    expect(skills[0].copyOrigins?.[0]).toMatchObject({
      path: join(agentsCopy, 'SKILL.md'),
      source: { kind: 'personal', label: 'Personal' }
    })
    const claude = sharedSkillEngineView(
      { skills, builtAt: 0 },
      'claude',
      'claude',
      fx.homes,
      fx.workspace,
      fx.home
    ).entries[0]
    expect(claude).toMatchObject({
      state: 'native',
      engineName: 'tools:pdf',
      nativePath: pluginOrigin?.path
    })
  })

  it('names a symlink-renamed skill after the folder Claude sees', async () => {
    const fx = await fixture()
    const real = await writeSkill(join(fx.home, '.agents', 'skills'), 'pdf-tool')
    await mkdir(join(fx.homes.claude, 'skills'), { recursive: true })
    await symlink(real, join(fx.homes.claude, 'skills', 'pdf'), 'dir')

    const skills = await inventoryOf(fx)
    const claude = sharedSkillEngineView(
      { skills, builtAt: 0 },
      'claude',
      'claude',
      fx.homes,
      fx.workspace,
      fx.home
    ).entries[0]

    expect(skills).toHaveLength(1)
    expect(skills[0].displayName).toBe('pdf-tool')
    expect(claude).toMatchObject({ state: 'native', engineName: 'pdf' })
  })

  it('keeps two skills with one name and different content as separate entries', async () => {
    const fx = await fixture()
    await writeSkill(join(fx.homes.claude, 'skills'), 'review', 'review', 'Claude flavour.')
    await writeSkill(join(fx.home, '.agents', 'skills'), 'review', 'review', 'Agents flavour.')

    const skills = await inventoryOf(fx)

    expect(skills.map((skill) => skill.displayName)).toEqual(['review', 'review'])
    expect(new Set(skills.map((skill) => skill.contentHash)).size).toBe(2)
    expect(skills[0].skillFilePath).toBe(join(fx.home, '.agents', 'skills', 'review', 'SKILL.md'))
  })

  it('orders skills by precedence: Quirky, workspace, agents, Claude, Codex, other homes, plugins', async () => {
    const fx = await fixture()
    await enableClaudePlugin(fx, 'tools', { p: 'plug' })
    await writeSkill(join(fx.home, '.pi', 'agent', 'skills'), 'other-home')
    await writeSkill(join(fx.homes.codex, 'skills'), 'codex-home')
    await writeSkill(join(fx.homes.claude, 'skills'), 'claude-home')
    await writeSkill(join(fx.home, '.agents', 'skills'), 'agents-home')
    await writeSkill(join(fx.workspace, '.agents', 'skills'), 'workspace')
    const quirkySkillsRoot = join(fx.root, 'quirky', 'skills')
    await writeSkill(quirkySkillsRoot, 'quirky')

    const skills = await inventoryOf(fx, { quirkySkillsRoot })

    expect(skills.map((skill) => skill.displayName)).toEqual([
      'quirky',
      'workspace',
      'agents-home',
      'claude-home',
      'codex-home',
      'other-home',
      'tools:plug'
    ])
  })
})

describe('buildSharedSkillInventory share switch', () => {
  it('marks a skill unshared when the path names its SKILL.md', async () => {
    const fx = await fixture()
    const directory = await writeSkill(join(fx.home, '.agents', 'skills'), 'pdf')
    await writeSkill(join(fx.home, '.agents', 'skills'), 'other')

    const skills = await inventoryOf(fx, { unsharedSkillPaths: [join(directory, 'SKILL.md')] })

    expect(named(skills, 'pdf')?.shared).toBe(false)
    expect(named(skills, 'other')?.shared).toBe(true)
  })

  it('resolves a symlinked path, so any route to the file switches it off', async () => {
    const fx = await fixture()
    const real = await writeSkill(join(fx.home, '.agents', 'skills'), 'pdf')
    await mkdir(join(fx.homes.claude, 'skills'), { recursive: true })
    await symlink(real, join(fx.homes.claude, 'skills', 'pdf'), 'dir')

    const skills = await inventoryOf(fx, {
      unsharedSkillPaths: [join(fx.homes.claude, 'skills', 'pdf', 'SKILL.md')]
    })

    expect(skills[0].shared).toBe(false)
  })

  it('marks a merged skill unshared when any one copy is switched off', async () => {
    const fx = await fixture()
    await writeSkill(join(fx.homes.claude, 'skills'), 'pdf')
    const agentsCopy = await writeSkill(join(fx.home, '.agents', 'skills'), 'pdf')
    const codexCopy = await writeSkill(join(fx.homes.codex, 'skills'), 'pdf')

    const viaCodexCopy = await inventoryOf(fx, {
      unsharedSkillPaths: [join(codexCopy, 'SKILL.md')]
    })
    const viaAgentsCopy = await inventoryOf(fx, {
      unsharedSkillPaths: [join(agentsCopy, 'SKILL.md')]
    })

    expect(viaCodexCopy).toHaveLength(1)
    expect(viaCodexCopy[0].shared).toBe(false)
    expect(viaAgentsCopy[0].shared).toBe(false)
  })

  it('ignores a switched-off path that no longer exists', async () => {
    const fx = await fixture()
    await writeSkill(join(fx.home, '.agents', 'skills'), 'pdf')

    const skills = await inventoryOf(fx, {
      unsharedSkillPaths: [join(fx.root, 'gone', 'SKILL.md')]
    })

    expect(skills[0].shared).toBe(true)
  })
})

describe('buildSharedSkillInventory failure', () => {
  it('never rejects, even for a home directory that does not exist', async () => {
    const fx = await fixture()

    await expect(
      buildSharedSkillInventory({
        homeDir: join(fx.root, 'no-such-home'),
        workspacePath: join(fx.root, 'no-such-workspace'),
        homes: {
          claude: join(fx.root, 'no-such-home', '.claude'),
          codex: join(fx.root, 'no-such-home', '.codex'),
          pi: join(fx.root, 'no-such-home', '.pi', 'agent'),
          grok: join(fx.root, 'no-such-home', '.grok')
        },
        unsharedSkillPaths: [],
        quirkySkillsRoot: join(fx.root, 'no-such-quirky')
      })
    ).resolves.toMatchObject({ skills: [] })
  })
})
