import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'

const NON_VISUAL_PATH =
  /(?:^|\/)(?:docs|tests?|test-support|__tests__|__snapshots__|snapshots)\/|\.(?:test|spec|snap)(?:\.|$)|\.(?:md|mdx|markdown|lock|sh|bash)$/i
const DEPENDENCY_FILE =
  /(?:^|\/)(?:package(?:-lock)?\.json|pnpm-(?:lock|workspace)\.yaml|yarn\.lock|bun\.lockb)$/
const CATALOG_METADATA =
  /^(?:(?:collections|comments|review-comments|metadata)(?:\/|\.)|vitest\.config\.)/
const SUPPORT_PATH =
  /(?:^|\/)(?:fixtures|__fixtures__|mocks|__mocks__|node_modules|dist|out)\/|(?:[.-]fixtures?|\.(?:mock|stories))\./
const NON_PRODUCT_MOBILE_PATH = /^mobile\/(?:render-check|rpc-foundation|scripts)\//
const MOBILE_BUILD_SCRIPT =
  /^config\/scripts\/(?:build-(?:mobile-web-app-bundle|storybook-mobile-shell)|mobile-web-(?:app-render-harness|app-route-manifest|bundle-manifest|language-catalog|page-routes))\.mjs$/

// These inventories are test inputs, but define which production surfaces the catalog must cover.
const INVENTORY_FILES = new Set([
  'tests/e2e/helpers/storybook-inventory.ts',
  'tests/e2e/helpers/storybook-plugin-inventory.ts',
  'tests/e2e/helpers/storybook-desktop-states.ts',
  'config/plugin-projects.json',
  'resources/plugins/launch/bundled-plugins.json',
  'resources/plugins/launch/quirky-marketplace.json'
])

const CATALOG_SOURCE = /^(?:config|mobile)\/storybook\//
const PRODUCT_JSX = /^(?:src\/renderer|mobile|plugins|src\/packages\/plugin-sdk)\/.*\.[jt]sx$/
const RENDERER_SURFACE =
  /^src\/renderer\/(?:[^/]+\.html$|src\/(?:.*\.css$|(?:app-shell|assets|components|hooks|i18n|web)\/))/
const RENDERER_PRESENTATION =
  /^src\/renderer\/src\/lib\/(?:[^/]*(?:-classes|-color|-contrast|-display|-font(?:-family|-zoom)?|-format(?:ter)?|-icons?|-label(?:s|-selector)?|-layout|-presentation|-theme(?:-background|-data|-paint)?|-themes-data|-shortcut(?:s|-policy)?)\.ts$|(?:cn|utils|ui-zoom)\.ts$)/
const MOBILE_SURFACE =
  /^mobile\/(?:app\/|assets\/|web-entry\/|src\/(?:.*\.css$|(?:components|hooks|i18n|layout|navigation|style-scoping|theme)\/|(?:host-(?:list-action-sheet-actions|route-action-state|route-exit|route-notice)|pair-scan-styles)\.ts$))/
const PLUGIN_SURFACE =
  /^(?:plugins\/[^/]+\/(?:quirky-plugin\.json$|icon\.[^/]+$|src\/(?:.*\.css$|(?:ui|chat-view)\/|(?:panel|panel-inbox|panel-projects|pipeline-panel|worker-panel|worker-panel-actions|workstream-panel-provider)\.ts$))|resources\/plugins\/launch\/[^/]+\/(?:quirky-plugin\.json$|(?:locales|recipes)\/))/
const PLUGIN_SDK_UI =
  /^src\/packages\/plugin-sdk\/(?:panel|copy-text|live-resources|resource-follower|resource-views|resource-view-composition)\.(?:css|js|ts)$/
const SHARED_PRESENTATION =
  /^src\/shared\/(?:(?:styles|terminal-themes)\/|(?:app-theme-(?:background|palette|settings)|built-in-app-themes|browser-guest-native-theme|resolve-app-theme|terminal-custom-themes|terminal-theme-selection|terminal-title-contrast|pseudo-localization|ui-language)\.ts$)/
const CONTRACT_SOURCE =
  /^(?:src\/(?:shared|preload|main|renderer\/src|packages\/plugin-sdk)\/|plugins\/[^/]+\/src\/|mobile\/src\/).*\.[cm]?[jt]sx?$/
const CODE_EXTENSION = /\.[cm]?[jt]sx?$/
const STATIC_IMPORT =
  /(?:^\s*(?:import|export)\s+(?:[^'"`;]*?\bfrom\s*)?|\bimport\(\s*)['"]([^'"\r\n]+)['"]/gm
let catalogImports

function moduleKey(path) {
  return path.replace(CODE_EXTENSION, '')
}

function catalogImportPath(importer, specifier) {
  const source = specifier.split('?')[0]
  if (source.startsWith('.')) {
    return posix.join(posix.dirname(importer), source)
  }
  if (source.startsWith('@/') || source.startsWith('@renderer/')) {
    return `src/renderer/src/${source.slice(source.indexOf('/') + 1)}`
  }
  if (source.startsWith('@quirky/plugin-sdk/')) {
    return `src/packages/plugin-sdk/${source.slice('@quirky/plugin-sdk/'.length)}`
  }
  return ''
}

function collectCatalogImports(directory, imports, productionOnly = false) {
  const paths = readdirSync(directory, { withFileTypes: true })
  for (const entry of paths) {
    const catalogPath = `${entry.name}${entry.isDirectory() ? '/' : ''}`
    if (
      NON_VISUAL_PATH.test(catalogPath) ||
      (productionOnly ? SUPPORT_PATH.test(catalogPath) : CATALOG_METADATA.test(catalogPath))
    ) {
      continue
    }
    const path = `${directory}/${entry.name}`
    if (entry.isDirectory()) {
      collectCatalogImports(path, imports, productionOnly)
    } else if (entry.isFile() && CODE_EXTENSION.test(path)) {
      const text = readFileSync(path, 'utf8')
      for (const [, specifier] of text.matchAll(STATIC_IMPORT)) {
        if (productionOnly && !/^\.\.?\//.test(specifier)) {
          continue
        }
        const target = catalogImportPath(path, specifier)
        if (target && !target.startsWith('../')) {
          imports.add(moduleKey(target))
        }
      }
    }
  }
}

function collectPluginUiImports(imports) {
  if (!lstatSync('plugins', { throwIfNoEntry: false })?.isDirectory()) {
    return
  }
  for (const entry of readdirSync('plugins', { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue
    }
    const source = `plugins/${entry.name}/src`
    const ui = `${source}/ui`
    if (
      lstatSync(source, { throwIfNoEntry: false })?.isDirectory() &&
      lstatSync(ui, { throwIfNoEntry: false })?.isDirectory()
    ) {
      collectCatalogImports(ui, imports, true)
    }
  }
}

function isCatalogContract(path) {
  // Preview shims advertise the transport version without making it a visual contract.
  if (path === 'src/shared/protocol-version.ts' || !CONTRACT_SOURCE.test(path)) {
    return false
  }
  if (!catalogImports) {
    const imports = new Set()
    collectCatalogImports('config/storybook', imports)
    collectPluginUiImports(imports)
    catalogImports = imports
  }
  const key = moduleKey(path)
  return (
    catalogImports.has(key) || (key.endsWith('/index') && catalogImports.has(posix.dirname(key)))
  )
}

export function isNonProductMobilePath(path) {
  return NON_PRODUCT_MOBILE_PATH.test(path)
}

export function isMobileBuildInput(path) {
  return MOBILE_BUILD_SCRIPT.test(path)
}

export function isStorybookUiPath(path) {
  if (INVENTORY_FILES.has(path) || isMobileBuildInput(path)) {
    return true
  }
  if (NON_VISUAL_PATH.test(path) || DEPENDENCY_FILE.test(path)) {
    return false
  }
  const catalog = CATALOG_SOURCE.exec(path)
  if (catalog) {
    return !CATALOG_METADATA.test(path.slice(catalog[0].length))
  }
  if (SUPPORT_PATH.test(path) || isNonProductMobilePath(path)) {
    return false
  }
  return (
    PRODUCT_JSX.test(path) ||
    SHARED_PRESENTATION.test(path) ||
    RENDERER_SURFACE.test(path) ||
    RENDERER_PRESENTATION.test(path) ||
    MOBILE_SURFACE.test(path) ||
    PLUGIN_SURFACE.test(path) ||
    PLUGIN_SDK_UI.test(path) ||
    isCatalogContract(path)
  )
}

export function hasStorybookUiChanges(files) {
  return files.some(isStorybookUiPath)
}
