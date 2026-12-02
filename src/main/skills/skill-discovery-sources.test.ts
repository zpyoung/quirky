import { join, posix } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CODEX_PLUGIN_CACHE_ROOT_ID } from './fork-skill-plugin-attribution/skill-plugin-name-resolution'
import { buildSkillDiscoverySources } from './skill-discovery-sources'

const HOME = '/home/test'

function pathOf(
  roots: ReturnType<typeof buildSkillDiscoverySources>,
  id: string
): string | undefined {
  return roots.find((root) => root.id === id)?.path
}

describe('Codex home override', () => {
  it('keeps the default Codex roots under the home directory when absent', () => {
    const roots = buildSkillDiscoverySources({
      homeDir: HOME,
      pathApi: posix,
      includeCwd: false
    })
    expect(pathOf(roots, 'home-codex')).toBe('/home/test/.codex/skills')
    expect(pathOf(roots, CODEX_PLUGIN_CACHE_ROOT_ID)).toBe('/home/test/.codex/plugins/cache')
  })

  it('points both Codex roots at the given home', () => {
    const roots = buildSkillDiscoverySources({
      homeDir: HOME,
      codexHome: '/accounts/work/codex',
      includeCwd: false
    })
    expect(pathOf(roots, 'home-codex')).toBe(join('/accounts/work/codex', 'skills'))
    expect(pathOf(roots, CODEX_PLUGIN_CACHE_ROOT_ID)).toBe(
      join('/accounts/work/codex', 'plugins', 'cache')
    )
  })

  it('points the Pi home root at the given home', () => {
    const roots = buildSkillDiscoverySources({
      homeDir: HOME,
      piHome: '/accounts/work/pi',
      includeCwd: false
    })
    expect(pathOf(roots, 'home-pi')).toBe(join('/accounts/work/pi', 'skills'))
    expect(
      pathOf(buildSkillDiscoverySources({ homeDir: HOME, includeCwd: false }), 'home-pi')
    ).toBe(join(HOME, '.pi', 'agent', 'skills'))
  })

  it('leaves every other root where it was', () => {
    const paths = (codexHome?: string) =>
      buildSkillDiscoverySources({
        homeDir: HOME,
        pathApi: posix,
        includeCwd: false,
        ...(codexHome ? { codexHome } : {})
      })
        .filter((root) => root.id !== 'home-codex' && root.id !== CODEX_PLUGIN_CACHE_ROOT_ID)
        .map((root) => root.path)
    expect(paths('/accounts/work/codex')).toEqual(paths())
  })
})
