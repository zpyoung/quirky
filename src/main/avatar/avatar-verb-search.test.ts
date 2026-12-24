import { describe, expect, it } from 'vitest'
import { findAvatarVerbs } from './avatar-verb-search'

describe('avatar plugin workflow discovery', () => {
  it.each([
    'create a workstream',
    'start a workstream',
    'steer workstreams',
    'apply a pipeline',
    'start pipelines',
    'stop a pipeline'
  ])('finds the plugin action catalog before native orchestration for "%s"', (need) => {
    const matches = findAvatarVerbs(need)
    const catalogIndex = matches.findIndex((verb) => verb.name === 'plugins.listActions')
    const orchestrationIndex = matches.findIndex((verb) => verb.name === 'orchestration.run')

    expect(catalogIndex).toBeGreaterThanOrEqual(0)
    if (orchestrationIndex !== -1) {
      expect(catalogIndex).toBeLessThan(orchestrationIndex)
    }
    expect(matches[catalogIndex]).toMatchObject({ tier: 'found', floor: 'Never holds.' })
    expect(matches[catalogIndex]?.summary).toContain('plugins.runAction')
  })
})
