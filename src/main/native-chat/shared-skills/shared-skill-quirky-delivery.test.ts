import { describe, expect, it } from 'vitest'
import { quirkySkillDelivery } from './shared-skill-quirky-delivery'

const SHIPPED = {
  pluginDir: '/app/native-chat-visuals',
  skillsRoot: '/app/native-chat-visuals/skills'
}
const BUNDLE = {
  root: '/b',
  skillRoot: '/b/roots',
  claudeAddDir: '/b/claude',
  claudePluginDirs: [],
  pluginDir: '/b/plugin'
}

describe('quirkySkillDelivery', () => {
  it('keeps the folder Quirky ships its skills in while none is switched off', () => {
    expect(quirkySkillDelivery(SHIPPED, null)).toBe(SHIPPED)
    expect(quirkySkillDelivery(SHIPPED, { bundle: BUNDLE })).toBe(SHIPPED)
  })

  it('uses the bundle links once a Quirky skill is switched off', () => {
    expect(
      quirkySkillDelivery(SHIPPED, {
        quirkyFiltered: true,
        bundle: {
          ...BUNDLE,
          quirky: { skillRoot: '/b/quirky-roots', pluginDir: '/b/quirky-plugin' }
        }
      })
    ).toEqual({ pluginDir: '/b/quirky-plugin', skillsRoot: '/b/quirky-roots' })
  })

  it('delivers nothing rather than the shipped folder when the filtered set could not be built', () => {
    expect(quirkySkillDelivery(SHIPPED, { quirkyFiltered: true, bundle: null })).toBeNull()
    expect(quirkySkillDelivery(SHIPPED, { quirkyFiltered: true, bundle: BUNDLE })).toBeNull()
  })
})
