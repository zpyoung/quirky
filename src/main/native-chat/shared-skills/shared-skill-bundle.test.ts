import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  SharedSkill,
  SharedSkillEngineView,
  SharedSkillSource,
  SharedSkillState,
  SharedSkillViewEntry
} from '../../../shared/native-chat-shared-skills'
import {
  buildSharedSkillLaunchSnapshot,
  materializeSharedSkillBundle,
  readSharedSkillLaunchSnapshot,
  sweepSharedSkillBundles
} from './shared-skill-bundle'

const created: string[] = []

type Workspace = { root: string; stateDirectory: string; skillsRoot: string }

async function workspace(): Promise<Workspace> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'quirky-skill-bundle-')))
  created.push(root)
  const stateDirectory = join(root, 'state')
  const skillsRoot = join(root, 'skills')
  await mkdir(stateDirectory, { recursive: true })
  await mkdir(skillsRoot, { recursive: true })
  return { root, stateDirectory, skillsRoot }
}

async function skillOn(
  { skillsRoot }: Workspace,
  folder: string,
  source: SharedSkillSource,
  extra: Partial<SharedSkill> = {}
): Promise<SharedSkill> {
  const directoryPath = join(skillsRoot, folder)
  await mkdir(directoryPath, { recursive: true })
  await writeFile(join(directoryPath, 'SKILL.md'), `# ${folder}\n`, 'utf8')
  return {
    key: `key-${folder}`,
    displayName: folder,
    frontmatterName: folder,
    description: `${folder} description`,
    source,
    directoryPath,
    skillFilePath: join(directoryPath, 'SKILL.md'),
    copies: [join(directoryPath, 'SKILL.md')],
    contentHash: `hash-${folder}`,
    shared: true,
    ...extra
  }
}

function entry(
  skill: SharedSkill,
  state: SharedSkillState,
  linkName?: string
): SharedSkillViewEntry {
  return {
    skill,
    state,
    engineName: skill.displayName,
    ...(linkName ? { linkName } : {})
  }
}

function view(entries: SharedSkillViewEntry[]): SharedSkillEngineView {
  return { engine: 'claude', channel: 'claude', entries }
}

const PERSONAL: SharedSkillSource = { kind: 'personal', label: 'Personal' }
const QUIRKY: SharedSkillSource = { kind: 'quirky', label: 'Quirky' }

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(created.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function linkTarget(path: string): Promise<string> {
  expect((await lstat(path)).isSymbolicLink()).toBe(true)
  return readlink(path)
}

describe('materializeSharedSkillBundle layout', () => {
  async function mixedView(ws: Workspace) {
    const standalone = await skillOn(ws, 'pdf', PERSONAL)
    const pluginSkill = await skillOn(
      ws,
      'audit-folder',
      { kind: 'plugin', label: 'review' },
      { displayName: 'review:audit', pluginName: 'review' }
    )
    const native = await skillOn(ws, 'notes', PERSONAL)
    const quirky = await skillOn(ws, 'quirky-chat-visuals', QUIRKY)
    const entries = [
      entry(standalone, 'delivered', 'pdf'),
      entry(pluginSkill, 'delivered', 'review--audit'),
      entry(native, 'native'),
      entry(quirky, 'delivered')
    ]
    return { standalone, pluginSkill, native, quirky, entries }
  }

  it('builds the five parts under <state>/native-chat-skill-bundles/<session>', async () => {
    const ws = await workspace()
    const { standalone, pluginSkill, entries } = await mixedView(ws)

    const bundle = await materializeSharedSkillBundle({
      stateDirectory: ws.stateDirectory,
      sessionId: 'session-1',
      view: view(entries)
    })

    const root = join(ws.stateDirectory, 'native-chat-skill-bundles', 'session-1')
    expect(bundle).toEqual({
      root,
      skillRoot: join(root, 'roots'),
      claudeAddDir: join(root, 'claude'),
      claudePluginDirs: [join(root, 'claude-plugins', 'review')],
      pluginDir: join(root, 'plugin')
    })
    expect(await linkTarget(join(root, 'roots', 'pdf'))).toBe(standalone.directoryPath)
    expect(await linkTarget(join(root, 'roots', 'review--audit'))).toBe(pluginSkill.directoryPath)
    expect(await linkTarget(join(root, 'claude', '.claude', 'skills', 'pdf'))).toBe(
      standalone.directoryPath
    )
    expect(await linkTarget(join(root, 'claude-plugins', 'review', 'skills', 'audit-folder'))).toBe(
      pluginSkill.directoryPath
    )
    expect(await linkTarget(join(root, 'plugin', 'skills', 'pdf'))).toBe(standalone.directoryPath)
    expect(await linkTarget(join(root, 'plugin', 'skills', 'review--audit'))).toBe(
      pluginSkill.directoryPath
    )
  })

  it('links only the delivered skills, never native or Quirky ones', async () => {
    const ws = await workspace()
    const { entries } = await mixedView(ws)

    const bundle = await materializeSharedSkillBundle({
      stateDirectory: ws.stateDirectory,
      sessionId: 'session-1',
      view: view(entries)
    })

    expect((await readdir(bundle?.skillRoot ?? '')).sort()).toEqual(['pdf', 'review--audit'])
    expect(await readdir(join(bundle?.claudeAddDir ?? '', '.claude', 'skills'))).toEqual(['pdf'])
    expect((await readdir(join(bundle?.pluginDir ?? '', 'skills'))).sort()).toEqual([
      'pdf',
      'review--audit'
    ])
  })

  it('adds no Quirky links while every Quirky skill is shared', async () => {
    const ws = await workspace()
    const { entries } = await mixedView(ws)

    const bundle = await materializeSharedSkillBundle({
      stateDirectory: ws.stateDirectory,
      sessionId: 'session-1',
      view: view(entries)
    })

    expect(bundle?.quirky).toBeUndefined()
  })

  it('links only the Quirky skills still shared into a skills folder and a quirky-native-chat plugin', async () => {
    const ws = await workspace()
    const { entries } = await mixedView(ws)
    const visuals = await skillOn(ws, 'quirky-chat-visuals', QUIRKY)

    const bundle = await materializeSharedSkillBundle({
      stateDirectory: ws.stateDirectory,
      sessionId: 'session-1',
      view: view(entries),
      quirkySkills: [visuals]
    })

    const root = join(ws.stateDirectory, 'native-chat-skill-bundles', 'session-1')
    expect(bundle?.quirky).toEqual({
      skillRoot: join(root, 'quirky-roots'),
      pluginDir: join(root, 'quirky-plugin')
    })
    expect(await readdir(join(root, 'quirky-roots'))).toEqual(['quirky-chat-visuals'])
    expect(await readdir(join(root, 'quirky-plugin', 'skills'))).toEqual(['quirky-chat-visuals'])
    expect(await linkTarget(join(root, 'quirky-roots', 'quirky-chat-visuals'))).toBe(
      visuals.directoryPath
    )
    const manifest = JSON.parse(
      await readFile(join(root, 'quirky-plugin', '.claude-plugin', 'plugin.json'), 'utf8')
    )
    expect(manifest.name).toBe('quirky-native-chat')
  })

  it('builds an empty Quirky set, and still returns a bundle, when every Quirky skill is switched off', async () => {
    const ws = await workspace()
    const standalone = await skillOn(ws, 'pdf', PERSONAL)

    const bundle = await materializeSharedSkillBundle({
      stateDirectory: ws.stateDirectory,
      sessionId: 'session-1',
      view: view([entry(standalone, 'native')]),
      quirkySkills: []
    })

    expect(bundle?.quirky).toBeDefined()
    expect(await readdir(bundle?.quirky?.skillRoot ?? '')).toEqual([])
  })

  it('links skill folders, never a SKILL.md, and every link resolves to a folder', async () => {
    const ws = await workspace()
    const { entries } = await mixedView(ws)
    const bundle = await materializeSharedSkillBundle({
      stateDirectory: ws.stateDirectory,
      sessionId: 'session-1',
      view: view(entries)
    })

    for (const name of await readdir(bundle?.skillRoot ?? '')) {
      const link = join(bundle?.skillRoot ?? '', name)
      expect((await lstat(link)).isSymbolicLink()).toBe(true)
      expect((await stat(link)).isDirectory()).toBe(true)
      expect((await stat(join(link, 'SKILL.md'))).isFile()).toBe(true)
    }
  })

  it('generates a plugin.json for each source plugin and for the shared plugin', async () => {
    const ws = await workspace()
    const { entries } = await mixedView(ws)
    const bundle = await materializeSharedSkillBundle({
      stateDirectory: ws.stateDirectory,
      sessionId: 'session-1',
      view: view(entries)
    })

    const sourcePlugin = JSON.parse(
      await readFile(
        join(bundle?.claudePluginDirs[0] ?? '', '.claude-plugin', 'plugin.json'),
        'utf8'
      )
    )
    const sharedPlugin = JSON.parse(
      await readFile(join(bundle?.pluginDir ?? '', '.claude-plugin', 'plugin.json'), 'utf8')
    )
    expect(sourcePlugin.name).toBe('review')
    expect(sharedPlugin.name).toBe('quirky-shared')
  })

  it('records every view entry in snapshot.json, native and Quirky ones included', async () => {
    const ws = await workspace()
    const { entries } = await mixedView(ws)
    const bundle = await materializeSharedSkillBundle({
      stateDirectory: ws.stateDirectory,
      sessionId: 'session-1',
      view: view(entries)
    })

    const saved = JSON.parse(await readFile(join(bundle?.root ?? '', 'snapshot.json'), 'utf8'))

    expect(saved.entries).toEqual([
      { key: 'key-pdf', contentHash: 'hash-pdf', state: 'delivered' },
      { key: 'key-audit-folder', contentHash: 'hash-audit-folder', state: 'delivered' },
      { key: 'key-notes', contentHash: 'hash-notes', state: 'native' },
      {
        key: 'key-quirky-chat-visuals',
        contentHash: 'hash-quirky-chat-visuals',
        state: 'delivered'
      }
    ])
  })

  it('keeps the bundle folders private to the owner', async () => {
    const ws = await workspace()
    const { entries } = await mixedView(ws)
    const bundle = await materializeSharedSkillBundle({
      stateDirectory: ws.stateDirectory,
      sessionId: 'session-1',
      view: view(entries)
    })

    for (const folder of [
      join(ws.stateDirectory, 'native-chat-skill-bundles'),
      bundle?.root ?? '',
      bundle?.skillRoot ?? ''
    ]) {
      expect((await stat(folder)).mode & 0o777).toBe(0o700)
    }
  })

  it('numbers nothing itself: it uses the link names the view gave', async () => {
    const ws = await workspace()
    const first = await skillOn(ws, 'one', PERSONAL)
    const second = await skillOn(ws, 'two', PERSONAL)

    const bundle = await materializeSharedSkillBundle({
      stateDirectory: ws.stateDirectory,
      sessionId: 'session-1',
      view: view([entry(first, 'delivered', 'same'), entry(second, 'delivered', 'same-2')])
    })

    expect((await readdir(bundle?.skillRoot ?? '')).sort()).toEqual(['same', 'same-2'])
  })

  it('leaves the skill folders it links to untouched', async () => {
    const ws = await workspace()
    const { standalone, entries } = await mixedView(ws)

    await materializeSharedSkillBundle({
      stateDirectory: ws.stateDirectory,
      sessionId: 'session-1',
      view: view(entries)
    })
    await sweepSharedSkillBundles(ws.stateDirectory, new Set())

    expect(await readdir(standalone.directoryPath)).toEqual(['SKILL.md'])
    expect(await readdir(ws.skillsRoot)).toHaveLength(4)
  })
})

describe('materializeSharedSkillBundle outcomes', () => {
  it('returns null when nothing but native and Quirky skills are in the view, and still saves the snapshot', async () => {
    const ws = await workspace()
    const native = await skillOn(ws, 'notes', PERSONAL)
    const quirky = await skillOn(ws, 'quirky-chat-visuals', QUIRKY)
    const launchView = view([entry(native, 'native'), entry(quirky, 'delivered')])

    const bundle = await materializeSharedSkillBundle({
      stateDirectory: ws.stateDirectory,
      sessionId: 'session-1',
      view: launchView
    })

    expect(bundle).toBeNull()
    expect(await readSharedSkillLaunchSnapshot(ws.stateDirectory, 'session-1')).toMatchObject({
      entries: [
        { key: 'key-notes', state: 'native' },
        { key: 'key-quirky-chat-visuals', state: 'delivered' }
      ]
    })
  })

  it('swaps in the new bundle whole and leaves no build folder behind', async () => {
    const ws = await workspace()
    const first = await skillOn(ws, 'first', PERSONAL)
    const second = await skillOn(ws, 'second', PERSONAL)
    const input = { stateDirectory: ws.stateDirectory, sessionId: 'session-1' }

    await materializeSharedSkillBundle({
      ...input,
      view: view([entry(first, 'delivered', 'first')])
    })
    const bundle = await materializeSharedSkillBundle({
      ...input,
      view: view([entry(second, 'delivered', 'second')])
    })

    expect(await readdir(bundle?.skillRoot ?? '')).toEqual(['second'])
    expect(await readdir(join(ws.stateDirectory, 'native-chat-skill-bundles'))).toEqual([
      'session-1'
    ])
  })

  it('keeps each chat bundle apart', async () => {
    const ws = await workspace()
    const one = await skillOn(ws, 'one', PERSONAL)
    const two = await skillOn(ws, 'two', PERSONAL)

    const first = await materializeSharedSkillBundle({
      stateDirectory: ws.stateDirectory,
      sessionId: 'session-1',
      view: view([entry(one, 'delivered', 'one')])
    })
    const second = await materializeSharedSkillBundle({
      stateDirectory: ws.stateDirectory,
      sessionId: 'session-2',
      view: view([entry(two, 'delivered', 'two')])
    })

    expect(await readdir(first?.skillRoot ?? '')).toEqual(['one'])
    expect(await readdir(second?.skillRoot ?? '')).toEqual(['two'])
  })

  it.each(['', '.', '..', '../escape', 'a/b', 'a\\b'])(
    'refuses the session id %j as a folder name',
    async (sessionId) => {
      const ws = await workspace()
      const skill = await skillOn(ws, 'one', PERSONAL)

      const bundle = await materializeSharedSkillBundle({
        stateDirectory: ws.stateDirectory,
        sessionId,
        view: view([entry(skill, 'delivered', 'one')])
      })

      expect(bundle).toBeNull()
      expect(await readdir(ws.stateDirectory)).toEqual([])
      expect((await readdir(ws.root)).sort()).toEqual(['skills', 'state'])
    }
  )

  it('skips a plugin whose name is not a safe folder name but still links it for other channels', async () => {
    const ws = await workspace()
    const skill = await skillOn(
      ws,
      'audit',
      { kind: 'plugin', label: '../evil' },
      { displayName: '../evil:audit', pluginName: '../evil' }
    )

    const bundle = await materializeSharedSkillBundle({
      stateDirectory: ws.stateDirectory,
      sessionId: 'session-1',
      view: view([entry(skill, 'delivered', 'evil--audit')])
    })

    expect(bundle?.claudePluginDirs).toEqual([])
    expect(await readdir(bundle?.skillRoot ?? '')).toEqual(['evil--audit'])
    expect((await readdir(ws.root)).sort()).toEqual(['skills', 'state'])
  })

  it('refuses a bundles folder that is a symlink and writes nothing through it', async () => {
    const ws = await workspace()
    const elsewhere = join(ws.root, 'elsewhere')
    await mkdir(elsewhere, { recursive: true, mode: 0o755 })
    await symlink(elsewhere, join(ws.stateDirectory, 'native-chat-skill-bundles'), 'dir')
    const skill = await skillOn(ws, 'one', PERSONAL)

    await expect(
      materializeSharedSkillBundle({
        stateDirectory: ws.stateDirectory,
        sessionId: 'session-1',
        view: view([entry(skill, 'delivered', 'one')])
      })
    ).resolves.toBeNull()

    expect(await readdir(elsewhere)).toEqual([])
    expect((await stat(elsewhere)).mode & 0o777).toBe(0o755)
    expect(console.warn).toHaveBeenCalled()
  })

  it('refuses a session folder that is a symlink and leaves its target alone', async () => {
    const ws = await workspace()
    const parent = join(ws.stateDirectory, 'native-chat-skill-bundles')
    const elsewhere = join(ws.root, 'elsewhere')
    await mkdir(parent, { recursive: true })
    await mkdir(elsewhere, { recursive: true })
    await writeFile(join(elsewhere, 'keep.txt'), 'keep', 'utf8')
    await symlink(elsewhere, join(parent, 'session-1'), 'dir')
    const skill = await skillOn(ws, 'one', PERSONAL)

    await expect(
      materializeSharedSkillBundle({
        stateDirectory: ws.stateDirectory,
        sessionId: 'session-1',
        view: view([entry(skill, 'delivered', 'one')])
      })
    ).resolves.toBeNull()

    expect(await readdir(elsewhere)).toEqual(['keep.txt'])
    expect((await lstat(join(parent, 'session-1'))).isSymbolicLink()).toBe(true)
    expect(await readdir(parent)).toEqual(['session-1'])
  })

  it('never rejects: it logs and returns null when the state folder cannot be used', async () => {
    const ws = await workspace()
    const blocker = join(ws.root, 'not-a-folder')
    await writeFile(blocker, 'file', 'utf8')
    const skill = await skillOn(ws, 'one', PERSONAL)

    await expect(
      materializeSharedSkillBundle({
        stateDirectory: blocker,
        sessionId: 'session-1',
        view: view([entry(skill, 'delivered', 'one')])
      })
    ).resolves.toBeNull()
    expect(console.warn).toHaveBeenCalled()
  })
})

describe('launch snapshot', () => {
  it('lists each view entry by key, content hash and state', async () => {
    const ws = await workspace()
    const skill = await skillOn(ws, 'pdf', PERSONAL)

    expect(buildSharedSkillLaunchSnapshot(view([entry(skill, 'pickToUse')]), 42)).toEqual({
      builtAt: 42,
      entries: [{ key: 'key-pdf', contentHash: 'hash-pdf', state: 'pickToUse' }]
    })
  })

  it('round-trips through the bundle folder', async () => {
    const ws = await workspace()
    const skill = await skillOn(ws, 'pdf', PERSONAL)
    const launchView = view([entry(skill, 'delivered', 'pdf')])
    await materializeSharedSkillBundle({
      stateDirectory: ws.stateDirectory,
      sessionId: 'session-1',
      view: launchView
    })

    const snapshot = await readSharedSkillLaunchSnapshot(ws.stateDirectory, 'session-1')

    expect(snapshot?.entries).toEqual(buildSharedSkillLaunchSnapshot(launchView).entries)
    expect(snapshot?.builtAt).toEqual(expect.any(Number))
  })

  it('reads null for a chat with no bundle, an unreadable file and an unsafe id', async () => {
    const ws = await workspace()
    const folder = join(ws.stateDirectory, 'native-chat-skill-bundles', 'session-1')
    await mkdir(folder, { recursive: true })

    expect(await readSharedSkillLaunchSnapshot(ws.stateDirectory, 'session-9')).toBeNull()
    expect(await readSharedSkillLaunchSnapshot(ws.stateDirectory, 'session-1')).toBeNull()
    await writeFile(join(folder, 'snapshot.json'), '{ not json', 'utf8')
    expect(await readSharedSkillLaunchSnapshot(ws.stateDirectory, 'session-1')).toBeNull()
    await writeFile(
      join(folder, 'snapshot.json'),
      JSON.stringify({ builtAt: 1, entries: 'x' }),
      'utf8'
    )
    expect(await readSharedSkillLaunchSnapshot(ws.stateDirectory, 'session-1')).toBeNull()
    expect(await readSharedSkillLaunchSnapshot(ws.stateDirectory, '../session-1')).toBeNull()
  })
})

describe('sweepSharedSkillBundles', () => {
  const LONG_AGO = new Date(Date.now() - 60 * 60_000)

  async function bundleFolder(ws: Workspace, name: string, age: Date | null): Promise<string> {
    const folder = join(ws.stateDirectory, 'native-chat-skill-bundles', name)
    await mkdir(join(folder, 'roots'), { recursive: true })
    await writeFile(join(folder, 'snapshot.json'), '{}', 'utf8')
    if (age) {
      await utimes(folder, age, age)
    }
    return folder
  }

  it('removes the bundle of a chat that is no longer live and keeps live ones', async () => {
    const ws = await workspace()
    const live = await bundleFolder(ws, 'session-live', LONG_AGO)
    const gone = await bundleFolder(ws, 'session-gone', LONG_AGO)

    await sweepSharedSkillBundles(ws.stateDirectory, new Set(['session-live']))

    expect((await stat(live)).isDirectory()).toBe(true)
    await expect(stat(gone)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps a recently written folder of a chat the live list may not have caught yet', async () => {
    const ws = await workspace()
    const fresh = await bundleFolder(ws, 'session-new', null)

    await sweepSharedSkillBundles(ws.stateDirectory, new Set())

    expect((await stat(fresh)).isDirectory()).toBe(true)
  })

  it('removes build and swap leftovers of a chat once they are old', async () => {
    const ws = await workspace()
    const leftover = await bundleFolder(ws, 'session-live.tmp-abc123', LONG_AGO)
    const aside = await bundleFolder(ws, 'session-live.old-abc123', LONG_AGO)
    const live = await bundleFolder(ws, 'session-live', LONG_AGO)

    await sweepSharedSkillBundles(ws.stateDirectory, new Set(['session-live']))

    await expect(stat(leftover)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(aside)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await stat(live)).isDirectory()).toBe(true)
  })

  it('removes links without following them into the skill folders', async () => {
    const ws = await workspace()
    const skill = await skillOn(ws, 'pdf', PERSONAL)
    await materializeSharedSkillBundle({
      stateDirectory: ws.stateDirectory,
      sessionId: 'session-gone',
      view: view([entry(skill, 'delivered', 'pdf')])
    })
    const folder = join(ws.stateDirectory, 'native-chat-skill-bundles', 'session-gone')
    await utimes(folder, LONG_AGO, LONG_AGO)

    await sweepSharedSkillBundles(ws.stateDirectory, new Set())

    await expect(stat(folder)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readdir(skill.directoryPath)).toEqual(['SKILL.md'])
  })

  it('does not follow a symlinked bundles folder', async () => {
    const ws = await workspace()
    const elsewhere = join(ws.root, 'elsewhere')
    const victim = join(elsewhere, 'session-gone')
    await mkdir(victim, { recursive: true })
    await utimes(victim, LONG_AGO, LONG_AGO)
    await symlink(elsewhere, join(ws.stateDirectory, 'native-chat-skill-bundles'), 'dir')

    await sweepSharedSkillBundles(ws.stateDirectory, new Set())

    expect((await stat(victim)).isDirectory()).toBe(true)
  })

  it('does nothing and does not reject when there is no bundles folder', async () => {
    const ws = await workspace()

    await expect(sweepSharedSkillBundles(ws.stateDirectory, new Set())).resolves.toBeUndefined()
    await expect(
      sweepSharedSkillBundles(join(ws.root, 'missing-state'), new Set())
    ).resolves.toBeUndefined()
  })
})
