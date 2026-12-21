import { describe, expect, it } from 'vitest'
import {
  LOCAL_BUILD_APP_NAME,
  LOCAL_BUILD_BUNDLE_ID,
  checkOutputDir,
  localBuildIdentity,
  parseArgs
} from './local-modules-isolated-build.mjs'

describe('localBuildIdentity', () => {
  const baseEnv = {
    PATH: '/usr/bin',
    HOME: '/Users/dev',
    QUIRKY_USER_DATA_PATH: '/Users/dev/Library/Application Support/Quirky',
    QUIRKY_AGENT_HOOK_PORT: '1234',
    QUIRKY_PAIRING_CODE: 'secret'
  }

  it('uses a distinct app identity and a profile under the output directory', () => {
    const identity = localBuildIdentity({ outDir: '/o/b', planId: 'f'.repeat(64), baseEnv })
    expect(identity.appName).toBe(LOCAL_BUILD_APP_NAME)
    expect(identity.bundleId).toMatch(/\.localbuild$/)
    expect(identity.env.QUIRKY_DEV_MACOS_BUNDLE_ID).toBe(LOCAL_BUILD_BUNDLE_ID)
    expect(identity.env.QUIRKY_USER_DATA_PATH).toBe('/o/b/profile')
    expect(identity.env.QUIRKY_DEV_USER_DATA_PATH).toBe('/o/b/profile')
    expect(identity.env.QUIRKY_DEV_INSTANCE_KEY).toBe(`localbuild:${'f'.repeat(12)}`)
  })

  it('drops inherited Quirky state and production paths', () => {
    const { env } = localBuildIdentity({ outDir: '/o/b', planId: 'f'.repeat(64), baseEnv })
    expect(env.QUIRKY_AGENT_HOOK_PORT).toBeUndefined()
    expect(env.QUIRKY_PAIRING_CODE).toBeUndefined()
    expect(JSON.stringify(env)).not.toContain('Application Support')
  })

  it('forwards the reserved debugging port', () => {
    const identity = localBuildIdentity({
      outDir: '/o/b',
      planId: 'f'.repeat(64),
      ports: { cdpPort: 9444, rendererPort: 15300 },
      baseEnv
    })
    expect(identity.extraArgs).toEqual(['--remote-debugging-port=9444'])
    expect(identity.env.QUIRKY_DEV_RENDERER_PORT).toBe('15300')
  })
})

describe('checkOutputDir', () => {
  const env = { HOME: '/Users/dev' }

  it('refuses a directory inside an installed Quirky profile', () => {
    expect(() =>
      checkOutputDir('/Users/dev/Library/Application Support/Quirky/b', '/work/repo', env)
    ).toThrow(/Application Support/)
  })

  it('refuses a directory inside the baseline', () => {
    expect(() => checkOutputDir('/work/repo/out/b', '/work/repo', env)).toThrow(
      /outside the baseline/
    )
  })

  it('refuses a path too long for runtime sockets', () => {
    expect(() => checkOutputDir(`/tmp/${'d'.repeat(80)}`, '/work/repo', env)).toThrow(/too long/)
  })
})

describe('parseArgs', () => {
  const required = ['--baseline', '/b', '--overlay', '/o', '--out', '/out', '--plan', 'p']

  it('enables the web projection only with --web', () => {
    expect(parseArgs(required).web).toBe(false)
    expect(parseArgs([...required, '--web']).web).toBe(true)
  })

  it('collects repeated dependency approvals', () => {
    const options = parseArgs([
      ...required,
      '--approve-dependency',
      'left-pad@1.3.0',
      '--approve-dependency',
      '@scope/pkg'
    ])
    expect(options.approvedDependencies).toEqual(['left-pad@1.3.0', '@scope/pkg'])
  })

  it('refuses a dependency approval that is not a package name', () => {
    expect(() => parseArgs([...required, '--approve-dependency', '../evil'])).toThrow(
      /--approve-dependency needs/
    )
  })

  it('rebuilds native targets only when asked', () => {
    expect(parseArgs(required).native).toBe(false)
    expect(parseArgs([...required, '--native']).native).toBe(true)
  })

  it('requires the baseline, overlay, output and plan', () => {
    expect(() => parseArgs(['--baseline', '/b'])).toThrow(/Missing --overlay/)
  })
})
