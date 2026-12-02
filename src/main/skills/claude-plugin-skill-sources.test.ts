import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  discoverClaudePluginSkillSources,
  getClaudePluginMetadataPaths,
  resolveClaudePluginSkillSources
} from './claude-plugin-skill-sources'

function installedPlugins(installs: Record<string, Record<string, unknown>[]>): string {
  return JSON.stringify({ version: 2, plugins: installs })
}

function settings(enabledPlugins: Record<string, boolean>): string {
  return JSON.stringify({ enabledPlugins })
}

describe('Claude plugin skill sources', () => {
  const pluginId = 'compound-engineering@compound-engineering-plugin'
  const projectPath = join('/workspace', 'quirky')
  const cwd = join(projectPath, 'worktree')

  it('selects the applicable project install over a stale user version', () => {
    const roots = resolveClaudePluginSkillSources({
      cwd,
      metadata: {
        installedPlugins: installedPlugins({
          [pluginId]: [
            {
              scope: 'user',
              installPath: '/home/alice/.claude/plugins/cache/compound/3.13.1',
              lastUpdated: '2026-06-23T00:00:00.000Z'
            },
            {
              scope: 'project',
              projectPath,
              installPath: '/home/alice/.claude/plugins/cache/compound/3.14.3',
              lastUpdated: '2026-06-25T00:00:00.000Z'
            }
          ]
        }),
        settings: [settings({ [pluginId]: true })]
      }
    })

    expect(roots).toEqual([
      expect.objectContaining({
        label: 'Claude plugin compound-engineering',
        pluginName: 'compound-engineering',
        path: join('/home/alice/.claude/plugins/cache/compound/3.14.3', 'skills'),
        sourceKind: 'plugin',
        providers: ['claude'],
        owner: 'claude'
      })
    ])
  })

  it('falls back to the user install outside the project scope', () => {
    const roots = resolveClaudePluginSkillSources({
      cwd: '/workspace/another-project',
      metadata: {
        installedPlugins: installedPlugins({
          [pluginId]: [
            {
              scope: 'user',
              installPath: '/home/alice/.claude/plugins/cache/compound/user'
            },
            {
              scope: 'project',
              projectPath,
              installPath: '/home/alice/.claude/plugins/cache/compound/project'
            }
          ]
        }),
        settings: [settings({ [pluginId]: true })]
      }
    })

    expect(roots[0]?.path).toBe(join('/home/alice/.claude/plugins/cache/compound/user', 'skills'))
  })

  it('honors project and local settings overrides for disabled plugins', () => {
    const roots = resolveClaudePluginSkillSources({
      cwd,
      metadata: {
        installedPlugins: installedPlugins({
          [pluginId]: [
            {
              scope: 'project',
              projectPath,
              installPath: '/home/alice/.claude/plugins/cache/compound/3.14.3'
            }
          ]
        }),
        settings: [settings({ [pluginId]: true }), settings({ [pluginId]: false })]
      }
    })

    expect(roots).toEqual([])
  })

  it('chooses the newest applicable install within the same scope', () => {
    const roots = resolveClaudePluginSkillSources({
      cwd,
      metadata: {
        installedPlugins: installedPlugins({
          [pluginId]: [
            {
              scope: 'project',
              projectPath,
              installPath: '/home/alice/.claude/plugins/cache/compound/old',
              lastUpdated: '2026-01-01T00:00:00.000Z'
            },
            {
              scope: 'project',
              projectPath,
              installPath: '/home/alice/.claude/plugins/cache/compound/new',
              lastUpdated: '2026-07-01T00:00:00.000Z'
            }
          ]
        }),
        settings: [settings({ [pluginId]: true })]
      }
    })

    expect(roots[0]?.path).toBe(join('/home/alice/.claude/plugins/cache/compound/new', 'skills'))
  })
})

describe('Claude home override', () => {
  const created: string[] = []

  afterEach(async () => {
    await Promise.all(created.splice(0).map((path) => rm(path, { recursive: true, force: true })))
  })

  async function writeFileIn(path: string, content: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content, 'utf8')
  }

  it('reads metadata under <homeDir>/.claude when no Claude home is given', () => {
    expect(getClaudePluginMetadataPaths('/home/me', '/work')).toEqual({
      installedPlugins: join('/home/me', '.claude', 'plugins', 'installed_plugins.json'),
      settings: [
        join('/home/me', '.claude', 'settings.json'),
        join('/work', '.claude', 'settings.json'),
        join('/work', '.claude', 'settings.local.json')
      ]
    })
  })

  it('reads user metadata from the given Claude home and project settings from the workspace', () => {
    expect(
      getClaudePluginMetadataPaths('/home/me', '/work', undefined, '/accounts/work/claude')
    ).toEqual({
      installedPlugins: join('/accounts/work/claude', 'plugins', 'installed_plugins.json'),
      settings: [
        join('/accounts/work/claude', 'settings.json'),
        join('/work', '.claude', 'settings.json'),
        join('/work', '.claude', 'settings.local.json')
      ]
    })
  })

  it('finds a plugin enabled only in the given Claude home', async () => {
    const root = await mkdtemp(join(tmpdir(), 'quirky-claude-home-'))
    created.push(root)
    const homeDir = join(root, 'home')
    const claudeHome = join(root, 'account', 'claude')
    const cwd = join(root, 'workspace')
    const installPath = join(claudeHome, 'plugins', 'cache', 'market', 'tools', '1.0.0')
    await mkdir(cwd, { recursive: true })
    await writeFileIn(
      join(claudeHome, 'plugins', 'installed_plugins.json'),
      installedPlugins({ 'tools@market': [{ scope: 'user', installPath }] })
    )
    await writeFileIn(join(claudeHome, 'settings.json'), settings({ 'tools@market': true }))

    expect(await discoverClaudePluginSkillSources({ homeDir, cwd })).toEqual([])
    expect(await discoverClaudePluginSkillSources({ homeDir, cwd, claudeHome })).toEqual([
      expect.objectContaining({ pluginName: 'tools', path: join(installPath, 'skills') })
    ])
  })
})
