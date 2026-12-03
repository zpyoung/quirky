import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SharedSkill, SharedSkillLaunch } from '../../../../shared/native-chat-shared-skills'
import { sharedSkillFileIds } from '../../../native-chat/shared-skills/shared-skill-file-identity'
import { mapRuntimeError } from '../errors'
import {
  readSharedSkillFile,
  SkillFileNotFoundError,
  SKILL_FILE_READ_MAX_BYTES
} from './structured-agent-session-read-skill-file'

const PERSONAL = { kind: 'personal', label: 'Personal' } as const

let root = ''
let skillFile = ''
let launch: SharedSkillLaunch

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'read-skill-file-')))
  const dir = join(root, 'skills', 'review')
  await mkdir(dir, { recursive: true })
  skillFile = join(dir, 'SKILL.md')
  await writeFile(skillFile, '# review\nDo it.\n', 'utf8')
  const skill: SharedSkill = {
    key: 'key:review',
    displayName: 'review',
    frontmatterName: 'review',
    description: '',
    source: PERSONAL,
    directoryPath: dir,
    skillFilePath: skillFile,
    copies: [skillFile],
    contentHash: 'hash',
    shared: true
  }
  const view: SharedSkillLaunch['view'] = {
    engine: 'pi',
    channel: 'pi-skill',
    entries: [{ skill, state: 'delivered', engineName: 'skill:review', linkName: 'review' }]
  }
  launch = {
    view,
    bundle: {
      root: join(root, 'bundle'),
      skillRoot: join(root, 'bundle', 'roots'),
      claudeAddDir: join(root, 'bundle', 'claude'),
      claudePluginDirs: [],
      pluginDir: join(root, 'bundle', 'plugin')
    },
    snapshot: { builtAt: 1, entries: [] },
    deliveryRefused: false,
    fileIds: await sharedSkillFileIds(view)
  }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('readSharedSkillFile', () => {
  it('reads a SKILL.md the view lists', async () => {
    await expect(readSharedSkillFile(launch, skillFile)).resolves.toEqual({
      name: 'review',
      path: skillFile,
      source: PERSONAL,
      content: '# review\nDo it.\n',
      truncated: false
    })
  })

  it('reads it through the bundle link path', async () => {
    await mkdir(join(root, 'bundle', 'roots'), { recursive: true })
    await symlink(join(root, 'skills', 'review'), join(root, 'bundle', 'roots', 'review'), 'dir')
    const linked = join(root, 'bundle', 'roots', 'review', 'SKILL.md')
    await expect(readSharedSkillFile(launch, linked)).resolves.toMatchObject({
      path: linked,
      content: '# review\nDo it.\n'
    })
  })

  it('cuts a file at the cap and says so', async () => {
    await writeFile(skillFile, 'a'.repeat(SKILL_FILE_READ_MAX_BYTES + 10), 'utf8')
    const result = await readSharedSkillFile(launch, skillFile)
    expect(result.truncated).toBe(true)
    expect(result.content).toHaveLength(SKILL_FILE_READ_MAX_BYTES)
  })

  it('refuses a path outside the view, even a real file next to it', async () => {
    const sibling = join(root, 'skills', 'review', 'notes.md')
    await writeFile(sibling, 'secret', 'utf8')
    await expect(readSharedSkillFile(launch, sibling)).rejects.toThrow('not_found')
    await expect(readSharedSkillFile(launch, '/etc/hosts')).rejects.toThrow('not_found')
  })

  it('refuses when the chat has no view, and when a listed file is gone', async () => {
    await expect(readSharedSkillFile(undefined, skillFile)).rejects.toThrow('not_found')
    await rm(skillFile)
    await expect(readSharedSkillFile(launch, skillFile)).rejects.toThrow('not_found')
  })

  it('reaches clients as a not_found code, not runtime_error', async () => {
    const error = await readSharedSkillFile(undefined, skillFile).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(SkillFileNotFoundError)
    expect(mapRuntimeError('r', { runtimeId: 'rt' }, error)).toMatchObject({
      ok: false,
      error: { code: 'not_found' }
    })
  })

  it('refuses a listed file swapped for a link to something the view does not list', async () => {
    const secret = join(root, 'secret.md')
    await writeFile(secret, 'secret', 'utf8')
    await rm(skillFile)
    await symlink(secret, skillFile)
    await expect(readSharedSkillFile(launch, skillFile)).rejects.toThrow('not_found')
  })

  it('refuses a listed folder swapped for a link to another folder', async () => {
    const elsewhere = join(root, 'elsewhere')
    await mkdir(elsewhere, { recursive: true })
    await writeFile(join(elsewhere, 'SKILL.md'), 'elsewhere', 'utf8')
    await rm(join(root, 'skills', 'review'), { recursive: true })
    await symlink(elsewhere, join(root, 'skills', 'review'), 'dir')
    await expect(readSharedSkillFile(launch, skillFile)).rejects.toThrow('not_found')
  })

  it('refuses a file other than the one the listed path named at launch', async () => {
    await rename(join(root, 'skills', 'review'), join(root, 'skills', 'moved'))
    await mkdir(join(root, 'skills', 'review'))
    await writeFile(skillFile, 'not the launched file', 'utf8')
    await expect(readSharedSkillFile(launch, skillFile)).rejects.toThrow('not_found')
  })

  it('refuses a bundle link retargeted at an unlisted folder', async () => {
    const elsewhere = join(root, 'elsewhere')
    await mkdir(elsewhere, { recursive: true })
    await writeFile(join(elsewhere, 'SKILL.md'), 'elsewhere', 'utf8')
    await mkdir(join(root, 'bundle', 'roots'), { recursive: true })
    await symlink(elsewhere, join(root, 'bundle', 'roots', 'review'), 'dir')
    await expect(
      readSharedSkillFile(launch, join(root, 'bundle', 'roots', 'review', 'SKILL.md'))
    ).rejects.toThrow('not_found')
  })
})
