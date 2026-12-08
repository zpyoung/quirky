import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import type * as nodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearSkillRootScanCache } from '../skills/discovery'

const os = vi.hoisted(() => ({ home: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof nodeOs>()
  return { ...actual, homedir: () => os.home }
})

import {
  createPipelineStageSkillLister,
  createSkillAvailabilityChecker
} from './pipeline-registration-ports'

const created: string[] = []

async function writeSkill(skillsRoot: string, folder: string): Promise<void> {
  await mkdir(join(skillsRoot, folder), { recursive: true })
  await writeFile(
    join(skillsRoot, folder, 'SKILL.md'),
    `---\nname: ${folder}\ndescription: ${folder} description\n---\n\nDo it.\n`,
    'utf8'
  )
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(value), 'utf8')
}

const store = { getSettings: () => ({ nativeChatUnsharedSkills: [] }) }

beforeEach(async () => {
  clearSkillRootScanCache()
  for (const name of ['HERMES_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) {
    vi.stubEnv(name, '')
  }
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  const root = await realpath(await mkdtemp(join(tmpdir(), 'quirky-stage-skills-')))
  created.push(root)
  os.home = join(root, 'home')
  await mkdir(os.home, { recursive: true })
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await Promise.all(created.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('createPipelineStageSkillLister', () => {
  it('lists enabled plugin skills under names the launch check resolves in any workspace', async () => {
    const claude = join(os.home, '.claude')
    await writeSkill(join(claude, 'skills'), 'personal-skill')
    const installPath = join(claude, 'plugins', 'cache', 'market', 'quirk', '1.0.0')
    await writeSkill(join(installPath, 'skills'), 'brainstorming')
    await writeJson(join(claude, 'plugins', 'installed_plugins.json'), {
      version: 2,
      plugins: { 'quirk@market': [{ scope: 'user', installPath }] }
    })
    await writeJson(join(claude, 'settings.json'), { enabledPlugins: { 'quirk@market': true } })
    await writeSkill(
      join(os.home, '.codex', 'plugins', 'cache', 'openai', 'disabled-plugin', '1.0.0', 'skills'),
      'codex-only'
    )

    const skills = await createPipelineStageSkillLister(store)()

    expect(skills).toEqual(['personal-skill', 'quirk:brainstorming'])
    const workspace = join(dirname(os.home), 'workspace')
    await mkdir(workspace, { recursive: true })
    const check = createSkillAvailabilityChecker(store)
    for (const skill of skills) {
      const availability = await check({ skill, homePath: workspace, memberPath: null })
      expect(availability.existsOnHost).toBe(true)
    }
  })
})
