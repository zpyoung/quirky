import { describe, expect, it } from 'vitest'
import { macReleaseScope } from './pr-mac-release-scope.mjs'

const none = { startup: false, updater: false, chat: false, removal: false }
const scope = (files, options = {}) =>
  macReleaseScope({ files, lines: new Map(), imports: () => new Set(), ...options })

describe('Mac release proof selection', () => {
  it('does not treat development-only dependencies or unrelated plugin work as shipped changes', () => {
    expect(
      scope(['pnpm-lock.yaml', 'config/storybook/main.ts', 'plugins/flows/README.md'])
    ).toEqual(none)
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
