import { describe, expect, it } from 'vitest'
import { QUIRKYD_TEMPLATE_TARGETS } from '../../src/shared/node-runtime-pin.ts'
import { assertTemplateBuildAllowed, requestedTemplateTargets } from './build-quirkyd-template.mjs'

describe('requestedTemplateTargets', () => {
  it('builds every target unless a subset is named', () => {
    expect(requestedTemplateTargets(['node', 'build-quirkyd-template.mjs'])).toEqual(
      QUIRKYD_TEMPLATE_TARGETS
    )
  })

  it('accepts a named subset once each', () => {
    expect(
      requestedTemplateTargets([
        'node',
        'build-quirkyd-template.mjs',
        '--targets',
        'linux-x64-glibc,linux-x64-musl,linux-x64-glibc'
      ])
    ).toEqual(['linux-x64-glibc', 'linux-x64-musl'])
  })

  it('refuses a missing target list', () => {
    expect(() =>
      requestedTemplateTargets(['node', 'build-quirkyd-template.mjs', '--targets'])
    ).toThrow(/--targets.*missing/)
  })

  it.each(['', 'linux-x64-glibc,sunos-sparc', 'darwin-x64', 'darwin-ppc64'])(
    'refuses an unsupported target list %j',
    (targets) => {
      expect(() =>
        requestedTemplateTargets(['node', 'build-quirkyd-template.mjs', `--targets=${targets}`])
      ).toThrow('--targets needs a comma-separated subset')
    }
  )
})

describe('assertTemplateBuildAllowed', () => {
  const argv = ['node', 'build-quirkyd-template.mjs']
  const dark = { QUIRKY_SIDEBAR_INPUTS: 'main' }

  it('refuses a dark switch for a release template', () => {
    expect(() => assertTemplateBuildAllowed(argv, dark)).toThrow('QUIRKY_SIDEBAR_INPUTS=main')
  })

  it('lets a dark switch through only for an explicit test template', () => {
    expect(() => assertTemplateBuildAllowed([...argv, '--dark-test-template'], dark)).not.toThrow()
  })

  it('allows a plain template either way', () => {
    expect(() => assertTemplateBuildAllowed(argv, {})).not.toThrow()
    expect(() => assertTemplateBuildAllowed([...argv, '--dark-test-template'], {})).not.toThrow()
  })
})
