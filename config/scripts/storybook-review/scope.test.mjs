import { expect, test } from 'vitest'
import { classifyPrJobs } from '../pr-code-change-scope.mjs'
import { hasStorybookUiChanges, isStorybookUiPath } from './scope.mjs'

test('production surfaces and catalog inputs route to Storybook alignment', () => {
  for (const file of [
    'src/renderer/src/app-shell/AppWorkspaceShell.tsx',
    'src/renderer/src/components/ui/button.tsx',
    'src/renderer/src/fork-heimdall/HeimdallPage.tsx',
    'src/renderer/standalone/FloatingToolbar.jsx',
    'src/renderer/src/lib/plugin-panel-navigation.ts',
    'src/renderer/src/hooks/useSettingsNavigationMetadata.ts',
    'src/renderer/src/assets/main.css',
    'src/renderer/src/i18n/index.ts',
    'src/shared/styles/scrollbar-sleek.css',
    'src/shared/built-in-app-themes.ts',
    'src/shared/ui-chrome-types.ts',
    'src/shared/github/check-types.ts',
    'src/main/browser/popup-origin-description.ts',
    'src/main/browser/popup-window-minimum-size.ts',
    'src/packages/plugin-sdk/panel.css',
    'mobile/app/_layout.tsx',
    'mobile/src/session/MobileNativeChatComposer.tsx',
    'mobile/web-entry/route-manifest.ts',
    'plugins/issues/src/ui/editor/editor.css',
    'plugins/issues/src/ui/editor/test-panel.ts',
    'plugins/issues/src/panel.ts',
    'plugins/project-resources/src/scope-options.ts',
    'plugins/pi-bolt/src/chat-view/pi-bolt.tsx',
    'plugins/pi-durable/quirky-plugin.json',
    'resources/plugins/launch/zpyoung.quirky-portuguese/locales/pt-BR.json',
    'resources/plugins/launch/bundled-plugins.json',
    'config/plugin-projects.json',
    'config/storybook/Controls/Actions.stories.tsx',
    'config/storybook/Agents/agent-data.ts',
    'config/storybook/Controls/fixtures/button.fixture.tsx',
    'config/storybook/preview.ts',
    'tests/e2e/helpers/storybook-inventory.ts',
    'tests/e2e/helpers/storybook-desktop-states.ts'
  ]) {
    expect(isStorybookUiPath(file), file).toBe(true)
    expect(classifyPrJobs([file])['storybook-alignment'], file).toBe(true)
  }
})

test('backend, tooling, and review metadata do not route to Storybook alignment', () => {
  const files = [
    'README.md',
    'docs/visuals/diagram.svg',
    'src/main/ipc/pty.ts',
    'src/main/browser/browser-network-tunnel-proxy.ts',
    'src/renderer/src/runtime/runtime-legacy-inventory-budget.ts',
    'src/renderer/src/components/ui/button.test.tsx',
    'src/renderer/src/components/ui/__tests__/fixture.ts',
    'src/renderer/src/components/ui/__snapshots__/button.png',
    'src/renderer/src/components/ui/__fixtures__/DemoButton.tsx',
    'src/renderer/src/fork-heimdall/HeimdallPage.fixture.tsx',
    'mobile/src/session/__mocks__/MobileNativeChatComposer.tsx',
    'mobile/render-check/RenderHarness.tsx',
    'mobile/rpc-foundation/RpcHarness.tsx',
    'mobile/scripts/InspectRoutes.tsx',
    'src/shared/file-inventory-budget.ts',
    'src/shared/protocol-version.ts',
    'mobile/src/transport/rpc-subscription-inventory.ts',
    'mobile/scripts/prepare-release.sh',
    'plugins/issues/history-benchmark.mjs',
    'plugins/issues/src/history-store.ts',
    'plugins/project-resources/src/home-commands.ts',
    'plugins/project-resources/src/search-commands.ts',
    'plugins/issues/src/ui/editor/editor.test.ts',
    'plugins/issues/release-start-recovery.mjs',
    'plugins/issues/package.json',
    'pnpm-lock.yaml',
    'package.json',
    '.github/workflows/pr.yml',
    '.storybook/review/comments.json',
    '.storybook/collections/issues.json',
    '.storybook/metadata.json',
    'config/storybook/collections/issues-designs.json',
    'config/storybook/storybook.lock',
    'config/storybook/vitest.config.ts',
    'config/scripts/storybook-review/alignment.mjs',
    'tests/e2e/storybook-inventory.spec.ts',
    'tests/e2e/helpers/storybook-shell-scenes.ts',
    'tests/e2e/helpers/storybook-live-entries.ts'
  ]
  for (const file of files) {
    expect(isStorybookUiPath(file), file).toBe(false)
  }
  expect(hasStorybookUiChanges(files)).toBe(false)
  expect(classifyPrJobs(files)['storybook-alignment']).toBe(false)
  expect(classifyPrJobs(['package.json']).test).toBe(true)
})

test('only mobile presentation and exact builder inputs route to alignment', () => {
  for (const file of [
    'config/scripts/build-mobile-web-app-bundle.mjs',
    'config/scripts/build-storybook-mobile-shell.mjs',
    'config/scripts/mobile-web-app-render-harness.mjs',
    'config/scripts/mobile-web-bundle-manifest.mjs',
    'config/scripts/mobile-web-page-routes.mjs',
    'config/scripts/mobile-web-app-route-manifest.mjs',
    'config/scripts/mobile-web-language-catalog.mjs'
  ]) {
    expect(classifyPrJobs([file])['storybook-alignment'], file).toBe(true)
  }

  for (const file of [
    'config/scripts/build-mobile-web.mjs',
    'config/scripts/mobile-web-app-chunk-budget.mjs',
    'config/scripts/mobile-web-app-route-manifest.test.mjs',
    'mobile/app/_layout.test.tsx',
    'mobile/web-entry/__fixtures__/Route.tsx',
    'mobile/package.json',
    'mobile/babel.config.js',
    'mobile/metro.config.js',
    'mobile/pnpm-lock.yaml',
    'mobile/pnpm-workspace.yaml'
  ]) {
    expect(classifyPrJobs([file])['storybook-alignment'], file).toBe(false)
  }
})

test('an empty diff skips alignment; a rename away from a UI path still selects it', () => {
  expect(hasStorybookUiChanges([])).toBe(false)
  expect(classifyPrJobs([])['storybook-alignment']).toBe(false)
  const oldPath = 'src/renderer/src/components/ui/RetiredButton.tsx'
  const newPath = 'docs/archive/RetiredButton.tsx'
  // The decision job flattens renames to an old deletion and a new addition.
  expect(hasStorybookUiChanges([newPath, oldPath, 'package.json'])).toBe(true)
  expect(classifyPrJobs([newPath, oldPath, 'package.json'])['storybook-alignment']).toBe(true)
  expect(classifyPrJobs([oldPath])['storybook-alignment']).toBe(true)
})
