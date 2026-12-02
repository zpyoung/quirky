import { describe, expect, it } from 'vitest'
import type { SharedSkillBundle } from '../../shared/native-chat-shared-skills'
import {
  loadGrokVisualsSkill,
  loadOmpVisualsSkill,
  loadOpenCodeVisualsSkill,
  withOpenCodeSkillsPath,
  type AcpVisualsSkillInput
} from './acp-visuals-skill'

const SKILL = { pluginDir: '/app/plugin', skillsRoot: '/app/plugin/skills' }
const BUNDLE: SharedSkillBundle = {
  root: '/state/bundles/chat',
  skillRoot: '/state/bundles/chat/roots',
  claudeAddDir: '/state/bundles/chat/claude',
  claudePluginDirs: [],
  pluginDir: '/state/bundles/chat/plugin'
}

function input(overrides: Partial<AcpVisualsSkillInput> = {}): AcpVisualsSkillInput {
  return {
    skill: SKILL,
    bundle: null,
    version: null,
    env: {},
    ...overrides
  }
}

describe('Grok visuals skill', () => {
  it('names the plugin folder only on a release known to take --plugin-dir', async () => {
    await expect(loadGrokVisualsSkill(input({ version: '1.0.46' }))).resolves.toEqual({
      pluginDirs: ['/app/plugin']
    })
    await expect(loadGrokVisualsSkill(input({ version: '1.0.44' }))).resolves.toEqual({
      pluginDirs: ['/app/plugin']
    })
    await expect(loadGrokVisualsSkill(input({ version: '1.0.43' }))).resolves.toBeNull()
    await expect(loadGrokVisualsSkill(input({ version: null }))).resolves.toBeNull()
  })

  it("names Quirky's plugin and the shared-skill bundle, either alone or together", async () => {
    await expect(
      loadGrokVisualsSkill(input({ version: '1.0.50', bundle: BUNDLE }))
    ).resolves.toEqual({ pluginDirs: ['/app/plugin', BUNDLE.pluginDir] })
    await expect(
      loadGrokVisualsSkill(input({ version: '1.0.50', skill: null, bundle: BUNDLE }))
    ).resolves.toEqual({ pluginDirs: [BUNDLE.pluginDir] })
  })
})

describe('OpenCode visuals skill', () => {
  it('adds the skills root as the only inline config when the user has none', async () => {
    await expect(loadOpenCodeVisualsSkill(input({ version: '2.0.14' }))).resolves.toEqual({
      env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ skills: { paths: [SKILL.skillsRoot] } }) }
    })
  })

  it("keeps the user's own inline config and skill paths", () => {
    const merged = withOpenCodeSkillsPath(
      JSON.stringify({ model: 'm', skills: { paths: ['/mine'], urls: ['https://x'] } }),
      [SKILL.skillsRoot]
    )
    expect(JSON.parse(merged!)).toEqual({
      model: 'm',
      skills: { paths: ['/mine', SKILL.skillsRoot], urls: ['https://x'] }
    })
    expect(
      JSON.parse(withOpenCodeSkillsPath(JSON.stringify({ skills: ['/mine'] }), [SKILL.skillsRoot])!)
    ).toEqual({ skills: ['/mine', SKILL.skillsRoot] })
  })

  it("adds Quirky's skills root and the bundle root after the user's own paths", async () => {
    expect(
      JSON.parse(
        withOpenCodeSkillsPath(JSON.stringify({ skills: { paths: ['/mine'] } }), [
          SKILL.skillsRoot,
          BUNDLE.skillRoot
        ])!
      )
    ).toEqual({ skills: { paths: ['/mine', SKILL.skillsRoot, BUNDLE.skillRoot] } })
    await expect(
      loadOpenCodeVisualsSkill(input({ version: '2.0.14', skill: null, bundle: BUNDLE }))
    ).resolves.toEqual({
      env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ skills: { paths: [BUNDLE.skillRoot] } }) }
    })
  })

  it('leaves a config it cannot extend safely alone', async () => {
    for (const content of ['{ // jsonc\n}', '[]', '{"skills": 3}', '{"skills": {"paths": "/x"}}']) {
      expect(withOpenCodeSkillsPath(content, [SKILL.skillsRoot])).toBeNull()
    }
    await expect(
      loadOpenCodeVisualsSkill(
        input({ version: '2.0.14', env: { OPENCODE_CONFIG_CONTENT: 'not json' } })
      )
    ).resolves.toBeNull()
  })

  it("skips 1.x, where the inline list would replace the user's own skill paths", async () => {
    await expect(loadOpenCodeVisualsSkill(input({ version: '1.18.31' }))).resolves.toBeNull()
    await expect(loadOpenCodeVisualsSkill(input({ version: null }))).resolves.toBeNull()
  })
})

describe('OMP visuals skill', () => {
  it("names the plugin folder and leaves the user's own config files alone", async () => {
    await expect(
      loadOmpVisualsSkill(
        input({ version: '17.0.5', env: { PI_CONFIG_FILES: '/user/overlay.yml' } })
      )
    ).resolves.toEqual({ pluginDirs: ['/app/plugin'] })
  })

  it("repeats --plugin-dir for Quirky's plugin and the shared-skill bundle", async () => {
    await expect(loadOmpVisualsSkill(input({ bundle: BUNDLE }))).resolves.toEqual({
      pluginDirs: ['/app/plugin', BUNDLE.pluginDir]
    })
  })
})
