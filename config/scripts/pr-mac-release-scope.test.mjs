import { describe, expect, it } from 'vitest'
import { macReleaseScope } from './pr-mac-release-scope.mjs'

const none = { startup: false, modules: false, updater: false, chat: false, removal: false }
const scope = (files, options = {}) =>
  macReleaseScope({ files, lines: new Map(), imports: () => new Set(), ...options })

describe('Mac release proof selection', () => {
  it('does not treat development-only dependencies or unrelated plugin work as shipped changes', () => {
    expect(
      scope(['pnpm-lock.yaml', 'config/storybook/main.ts', 'plugins/flows/README.md'])
    ).toEqual(none)
  })

  it.each([
    '.github/workflows/local-modules-package.yml',
    '.github/workflows/macos-packaged-startup.yml',
    '.github/workflows/release-javascript.yml',
    'config/scripts/release-javascript-artifact.mjs',
    'config/scripts/ci-packaged-native-helpers.test.mjs',
    'config/scripts/local-modules-inventory.ts',
    'config/module-lab/build.mjs',
    'src/main/local-modules/resolve.ts',
    'src/renderer/src/foo/local-modules-test.ts',
    'src/renderer/src/foo/LocalModuleSettings.tsx',
    'src/cli/handlers/dev.ts',
    'src/cli/specs/dev.ts',
    'tests/e2e/packaged-module-overrides.spec.ts',
    'tests/e2e/packaged-local-modules-routes.spec.ts',
    'tests/e2e/helpers/packaged-old-quirky.ts',
    'tests/e2e/helpers/local-modules-stub.ts',
    'tests/e2e/helpers/quirky-app.ts'
  ])('selects local-module qualification for %s', (path) => {
    expect(scope([path]).modules).toBe(true)
  })

  it('qualifies both consumers when the common producer workflow changes', () => {
    expect(scope(['.github/workflows/local-modules-package.yml'])).toEqual({
      ...none,
      modules: true,
      startup: true
    })
  })

  it('does not qualify modules for unrelated package metadata or startup-only tests', () => {
    expect(scope(['package.json'])).toEqual(none)
    expect(scope(['tests/e2e/macos-packaged-startup.spec.ts'])).toEqual({ ...none, startup: true })
  })

  it('can require extraction removal without packaging the chat provider', () => {
    expect(scope(['config/scripts/check-workflow-extraction.mjs'])).toEqual({
      ...none,
      removal: true
    })
  })

  it('requires chat for a provider input without rerunning the removal experiment', () => {
    expect(scope(['tests/e2e/helpers/workflow-delivery.ts'])).toEqual({ ...none, chat: true })
  })

  it.each(['resources/build/entitlements.mac.plist', 'src/main/startup/main-process-quit.ts'])(
    'requires both install and startup proofs for %s',
    (path) => {
      expect(scope([path])).toMatchObject({ startup: true, updater: true })
    }
  )

  it('protects both installation and packaged journeys when runtime dependencies cannot be isolated', () => {
    expect(scope(['pnpm-lock.yaml'], { runtime: true })).toEqual({
      ...none,
      startup: true,
      updater: true,
      chat: true
    })
  })

  it('recognizes a removed chat provider by its old manifest, not a hardcoded project name', () => {
    const versions = (path) =>
      path === 'plugins/calendar/quirky-plugin.json' ? ['{"contributes":{"chatWorkflows":[]}}'] : []
    expect(scope(['plugins/calendar/src/panel.ts'], { versions }).chat).toBe(true)
    expect(
      scope(['config/plugin-projects.json'], {
        versions,
        lines: new Map([['config/plugin-projects.json', '"calendar",']])
      }).chat
    ).toBe(true)
    expect(scope(['plugins/other/src/panel.ts'], { versions }).chat).toBe(false)
  })
  it('tests both branches of the chat workflow when its definition changes', () => {
    expect(scope(['.github/workflows/chat-workflow-proof.yml'])).toEqual({
      ...none,
      chat: true,
      removal: true
    })
  })
})
