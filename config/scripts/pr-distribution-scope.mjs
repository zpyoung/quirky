import { NODE_SERVER_BUILD_SCRIPTS } from './node-server-change-scope.mjs'
import { nodeServerTestPaths } from './node-server-test-paths.mjs'
import {
  QUIRKYD_CHILD_ENTRY_POINTS,
  QUIRKYD_ENTRY_POINT,
  QUIRKYD_LAUNCHER_ENTRY_POINT
} from './quirkyd-entry-points.mjs'

const SERVER_PREFIXES = [
  'src/main/quirkyd/',
  'src/main/daemon/pty-subprocess/',
  'src/main/managed-server/',
  'src/main/ssh/',
  'src/main/sqlite/',
  'src/main/persistence/',
  'src/packages/process-host/',
  'native/',
  'config/patches/',
  'config/scripts/node-server-',
  '.github/actions/prepare-headless-compiler/',
  '.github/actions/prepare-native-runtime/',
  '.github/actions/prepare-quirkyd-prebuilds/'
]
const SERVER_FILES = new Set([
  ...NODE_SERVER_BUILD_SCRIPTS,
  QUIRKYD_ENTRY_POINT,
  QUIRKYD_LAUNCHER_ENTRY_POINT,
  ...Object.values(QUIRKYD_CHILD_ENTRY_POINTS),
  '.github/workflows/node-server-tests.yml',
  'config/dark-build-switches.cjs',
  'config/scripts/workspace-source-exports.mjs',
  'src/shared/node-runtime-pin.ts'
])
const SERVER_TESTS = nodeServerTestPaths({ artifact: true, template: true })
const EXTRACTION_PREFIXES = [
  'src/',
  'examples/plugins/',
  'plugins/',
  'mobile/app/',
  'mobile/src/',
  'resources/',
  'tests/',
  'config/scripts/'
]
const TSCONFIG = /^config\/tsconfig[^/]*\.json$/
const SDK_REFERENCE =
  /@quirky\/(?:plugin-sdk|process-host)\b|(?:^|\/)packages\/(?:plugin-sdk|process-host)\b/
const SERVER_REFERENCE =
  /@quirky\/process-host\b|(?:^|\/)packages\/process-host\b|@(?:main|shared)\//
const DISTRIBUTION_MANIFEST =
  /^(?:examples\/)?plugins\/[^/]+\/(?:package(?:-lock)?\.json|quirky-plugin\.json)$/
const SERVER_RUNTIME_BOUNDARY =
  /(?:^|[/.-])(?:permissions?|remote-exec(?:ution)?|migrations?|schema-version|version-skew)(?:[/.-]|$)/i
const SERVER_RPC_BOUNDARY = /(?:^|[/.-])(?:auth(?:entication|orization)?|e2ee-channel)(?:[/.-]|$)/i
const RPC_PERMISSION_EDIT = /\bpermission\s*:\s*['"`]/
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/

export function distributionScope({ files, lines, runtime, native }) {
  const server =
    Boolean(runtime || native) ||
    files.some(
      (file) =>
        SERVER_FILES.has(file) ||
        SERVER_PREFIXES.some((prefix) => file.startsWith(prefix)) ||
        /^config\/scripts\/[^/]*quirkyd[^/]*$/.test(file) ||
        SERVER_TESTS.some((selector) => file.startsWith(selector)) ||
        (/^src\/(?:main|shared)\//.test(file) &&
          !TEST_FILE.test(file) &&
          (SERVER_RUNTIME_BOUNDARY.test(file) ||
            (file.startsWith('src/main/runtime/rpc/') &&
              (SERVER_RPC_BOUNDARY.test(file) ||
                RPC_PERMISSION_EDIT.test(lines.get(file) ?? ''))))) ||
        (TSCONFIG.test(file) && SERVER_REFERENCE.test(lines.get(file) ?? ''))
    )
  const pack =
    Boolean(runtime) ||
    files.some(
      (file) =>
        file === '.github/workflows/plugin-kit.yml' ||
        file === 'config/plugin-projects.json' ||
        file === 'src/cli/plugin-build.ts' ||
        file === 'src/cli/plugin-chat-view-build.ts' ||
        file.startsWith('src/packages/plugin-sdk/') ||
        file.startsWith('tests/e2e/packed-contracts/') ||
        /^config\/scripts\/[^/]*(?:pack[^/]*plugin|plugin[^/]*pack)[^/]*$/.test(file) ||
        /^config\/scripts\/build-(?:cli|plugin-sdk|bundled-plugins)\.mjs$/.test(file) ||
        DISTRIBUTION_MANIFEST.test(file) ||
        (TSCONFIG.test(file) && SDK_REFERENCE.test(lines.get(file) ?? ''))
    )
  const extraction = files.some(
    (file) =>
      file === '.github/workflows/plugin-kit.yml' ||
      file === '.github/workflows/chat-workflow-proof.yml' ||
      file === 'config/plugin-projects.json' ||
      TSCONFIG.test(file) ||
      EXTRACTION_PREFIXES.some((prefix) => file.startsWith(prefix))
  )
  return { server, pack, extraction }
}
