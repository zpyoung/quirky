const { realpathSync } = require('node:fs')
const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')

const projectRoot = __dirname
const sharedRoot = path.resolve(projectRoot, '..', 'src', 'shared')
const pluginSdkRoot = path.resolve(projectRoot, '..', 'src', 'packages', 'plugin-sdk')

const {
  assertNoRejectedOverrides,
  createOverrideResolveRequest,
  loadSelectionManifest,
  requireLocalDevForManifest
} = require('./local-modules/selection-manifest.cjs')

const config = getDefaultConfig(projectRoot)

// Why: mobile source-control prompts use the same pure builders as desktop, and live plugin
// resources use the frame rules that plugins get from the SDK.
// Metro only watches mobile/ by default, so make these repo-root folders visible.
config.watchFolders = Array.from(
  new Set([...(config.watchFolders ?? []), sharedRoot, pluginSdkRoot])
)

const lucideIconsPrefix = 'lucide-react-native/dist/esm/icons/'
const defaultResolveRequest = config.resolver.resolveRequest
let lucideIconsDir
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName.startsWith(lucideIconsPrefix)) {
    lucideIconsDir ??= realpathSync(
      path.join(projectRoot, 'node_modules', 'lucide-react-native', 'dist', 'esm', 'icons')
    )
    return {
      type: 'sourceFile',
      filePath: path.join(lucideIconsDir, moduleName.slice(lucideIconsPrefix.length))
    }
  }
  if (
    (platform === 'android' || platform === 'ios') &&
    context.originModulePath.includes(`${path.sep}zod${path.sep}`) &&
    (moduleName === '../locales/index.cjs' || moduleName === './locales/index.cjs')
  ) {
    return {
      type: 'sourceFile',
      filePath: path.join(projectRoot, 'scripts', 'zod-locales-en-only-stub.cjs')
    }
  }
  return (defaultResolveRequest ?? context.resolveRequest)(context, moduleName, platform)
}

const manifestPath = requireLocalDevForManifest()
if (manifestPath) {
  const manifest = loadSelectionManifest(manifestPath)
  assertNoRejectedOverrides(manifest)
  const repoRoot = path.resolve(projectRoot, '..')
  const roots = new Set([...manifest.overrides.values()].map((override) => override.root))
  // overrides live in other checkouts: Metro must watch them and still find mobile's node_modules
  config.watchFolders = Array.from(new Set([...config.watchFolders, ...roots]))
  config.resolver.nodeModulesPaths = [
    ...(config.resolver.nodeModulesPaths ?? []),
    path.join(projectRoot, 'node_modules')
  ]
  config.resolver.resolveRequest = createOverrideResolveRequest({
    manifest,
    repoRoot,
    fallback: config.resolver.resolveRequest
  })
}

module.exports = config
