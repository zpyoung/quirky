import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SharedSkill, SharedSkillLaunch } from '../../../../shared/native-chat-shared-skills'
import {
  readSharedSkillFile,
  SKILL_FILE_READ_MAX_BYTES
} from './structured-agent-session-read-skill-file'

const PERSONAL = { kind: 'personal', label: 'Personal' } as const

let root = ''
let skillFile = ''
let launch: SharedSkillLaunch

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'read-skill-file-'))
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
  launch = {
    view: {
      engine: 'pi',
      channel: 'pi-skill',
      entries: [{ skill, state: 'delivered', engineName: 'skill:review', linkName: 'review' }]
    },
    bundle: {
      root: join(root, 'bundle'),
      skillRoot: join(root, 'bundle', 'roots'),
      claudeAddDir: join(root, 'bundle', 'claude'),
      claudePluginDirs: [],
      pluginDir: join(root, 'bundle', 'plugin')
    },
    snapshot: { builtAt: 1, entries: [] },
    deliveryRefused: false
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
})
