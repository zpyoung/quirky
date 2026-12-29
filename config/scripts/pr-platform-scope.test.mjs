import { expect, it } from 'vitest'
import { platformScope } from './pr-platform-scope.mjs'

function scope(entries, overrides = {}) {
  return platformScope({
    files: Object.keys(entries),
    lines: new Map(Object.entries(entries)),
    base: 'HEAD',
    source: 'HEAD',
    runtime: false,
    native: false,
    tooling: false,
    imports: () => new Set(),
    ...overrides
  })
}

it('does not route an ordinary source edit based on unedited lines or test-only text', () => {
  expect(
    scope({
      'src/main/format-report.ts': 'return sorted',
      'src/main/format-report.test.ts': `console.log(process.platform, 'darwin', t('fake'))`,
      'src/renderer/src/components/examples/Browser.stories.tsx':
        "export const story = t('example')",
      'config/scripts/log-platform.mjs': 'console.log(os.platform())'
    })
  ).toEqual({
    darwin: false,
    rust_native: false,
    quirkyd_browser: false,
    wire: false,
    localization: false,
    security: false,
    destructive: false,
    remote: false
  })
})

it('selects Mac coverage from deleted production platform logic or a native dependency change', () => {
  expect(
    scope({ 'src/shared/path-utils.ts': 'if (os.platform() === platform) return value' }).darwin
  ).toBe(true)
  expect(scope({ 'pnpm-lock.yaml': '' }, { native: true }).darwin).toBe(true)
})

it('distinguishes Rust helper inputs from Mac binaries', () => {
  expect(scope({ 'native/sidecar/src/main.rs': '' })).toMatchObject({
    rust_native: true,
    darwin: false
  })
  expect(scope({ 'resources/build/custom-helper.dylib': '' })).toMatchObject({
    rust_native: false,
    darwin: true
  })
  expect(scope({ 'resources/darwin/bin/quirky': '' }).darwin).toBe(true)
})

it('uses both-tree first imports of discovered Darwin and browser suites', () => {
  const darwinInput = 'src/main/legacy-platform-helper.ts'
  const browserInput = 'src/main/provider-input.ts'
  const indirectInput = 'src/main/indirect-provider-input.ts'
  const imports = (paths) =>
    new Set(
      paths.flatMap((path) => {
        if (path === 'src/main/browser/darwin-socket-owner-helper.test.ts') {
          return [darwinInput]
        }
        if (path === 'src/main/quirkyd/external-chromium-browser-process.integration.test.ts') {
          return [browserInput]
        }
        if (path === browserInput) {
          return [indirectInput]
        }
        return []
      })
    )
  expect(scope({ [darwinInput]: '' }, { imports }).darwin).toBe(true)
  expect(scope({ [browserInput]: '' }, { imports }).quirkyd_browser).toBe(true)
  expect(scope({ [indirectInput]: '' }, { imports }).quirkyd_browser).toBe(false)
})

it.each([
  'src/renderer/src/i18n/locales/en.json',
  'src/renderer/src/components/cart/locales-cart/en.json',
  'src/main/i18n/main-i18n.ts',
  'config/i18next.config.ts',
  'config/scripts/locale-translation-policy.mjs'
])('checks catalogs when %s changes', (file) => {
  expect(scope({ [file]: '' }).localization).toBe(true)
})

it('selects catalogs for removed production translation references', () => {
  expect(scope({ 'src/main/messages.ts': "return translate('old.message')" }).localization).toBe(
    true
  )
})

it('distinguishes version-skew production paths from unrelated migration tests', () => {
  expect(scope({ 'src/main/example/migration.ts': '' })).toMatchObject({
    wire: true,
    destructive: true
  })
  expect(scope({ 'src/main/example/schema-version-skew.ts': '' }).wire).toBe(true)
  expect(scope({ 'src/main/example/migration.test.ts': '' })).toMatchObject({
    wire: false,
    destructive: false
  })
  expect(scope({ 'src/shared/rpc-contract/future-payload.ts': '' }).wire).toBe(true)
})

it('routes sensitive production boundaries that do not advertise their risk in changed text', () => {
  expect(scope({ 'src/main/ipc/filesystem-auth.ts': 'return decision' }).security).toBe(true)
  expect(scope({ 'src/main/git/worktree-removal.ts': 'return result' }).destructive).toBe(true)
  expect(
    scope({ 'src/main/fork-heimdall/fleet-remote-command.ts': 'return invoke(command)' })
  ).toMatchObject({ remote: true, wire: true })
})
