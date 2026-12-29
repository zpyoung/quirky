import {
  CROSS_VERSION_WIRE_PREFIXES,
  QUIRKYD_BROWSER_PREFIXES,
  RUST_NATIVE_PREFIXES
} from './pr-code-change-scope.mjs'
import { listDarwinUnitFiles } from './pr-darwin-unit-scope.mjs'

const BROWSER_TEST = 'src/main/quirkyd/external-chromium-browser-process.integration.test.ts'
const CATALOG_TOOLS = [
  'config/scripts/fork-localization-catalog-check.mjs',
  'config/scripts/generate-runtime-required-english-catalog.mjs',
  'config/scripts/verify-localization-extraction.mjs',
  'config/scripts/verify-localization-catalog.mjs'
]
const SCRIPT = /\.[cm]?[jt]sx?$/i
const NON_PRODUCTION =
  /(?:^|\/)(?:__[^/]+__|tests?|fixtures?|test-support|test-utils)(?:\/|$)|(?:^|[./-])(?:tests?|spec|stories|fixtures?|test-support|test-utils|test-harness)(?:[./-])/i
const MAC_NAME = /(?:^|[/_.-])(?:darwin|mac(?:[ _-]?os)?)(?=$|[/_.-])/i
const MAC_CAMEL_NAME = /(?:^|\/)(?:macOS|macOs|mac|darwin|isMac)[A-Z]/
const MAC_LINE = /\b(?:darwin|macOS|isMac)\b|\bprocess\s*\.\s*platform\b|\bos\s*\.\s*platform\s*\(/i
const NATIVE_BINARY = /\.(?:node|dylib|swift|mm|so|dll|exe)$/i
const MAC_LIFECYCLE =
  /^(?:resources\/(?:darwin\/bin\/|build\/entitlements[^/]*\.plist$)|config\/(?:electron-builder[^/]*|scripts\/(?:verify-macos-entitlements|ensure-native-runtime|rebuild-native-deps|node-gyp-rebuild|electron-builder-native-rebuild|native-build-entry|shared-native-build)[^/]*)$|config\/patches\/node-pty@|src\/main\/(?:index\.ts$|updater(?:[./-]|$)|cli\/cli-installer(?:[./-]|$))|\.github\/(?:workflows\/(?:unit-darwin|macos-packaged-startup|macos-updater-tests)\.yml|actions\/(?:prepare-native-runtime|install-node-dependencies)\/action\.yml)$)/

const LOCALIZATION_INPUT =
  /^(?:src\/renderer\/src\/i18n\/|src\/renderer\/src\/(?:[^/]+\/)*locales[^/]*\/.+\.json$|src\/main\/i18n\/main-i18n\.ts$|config\/i18next\.config\.ts$|config\/scripts\/(?:[^/]*(?:localization|english-catalog)[^/]*|locale-(?:generic-ui-terms|translation-policy))\.mjs$)/
const TRANSLATION_LINE =
  /\bt\s*\(|\b(?:i18n|i18next|useTranslation|translate(?:Main)?|defaultValue|Trans|intl|formatMessage|localize|i18nKey|messageKey|translationKey)\b/
const MIGRATION_PATH =
  /(?:^|[/_.-])(?:migrations?|migrat(?:e|ing)|schema[-_.]version|version[-_.]skew|downgrade)(?=$|[/_.-])/i
const WIRE_PATH =
  /^(?:src\/shared\/rpc-contract\/|src\/main\/runtime\/rpc\/[^/]*(?:transport|negotiation|serializer))|(?:^|[/_.-])(?:wire-format|schema[-_.]version|protocol[-_.]version|serialized[-_.](?:state|format))(?=$|[/_.-])/i
const WIRE_LINE =
  /\b(?:schemaVersion|protocolVersion|wireVersion|wireFormat|serializedFormat|negotiateCapabilities)\b/

const SECURITY_PATH =
  /(?:^|[/_.-])(?:auth|authentication|authorization|oauth|webauthn|permissions?|pairing|credentials?|keychain|keyring|device-keys?|access-control|security|e2ee)(?=$|[/_.-])/i
const SECURITY_LINE =
  /\b(?:authorizeRequest|assertAuthorized|verifyAccessToken|checkPermission|revoke(?:Access|Device|Permission|Token)|validate(?:Pairing|Credentials)|requestMediaAccess)\b/
const DESTRUCTIVE_PATH =
  /(?:^|[/_.-])(?:delete|remove|removal|destructive|discard|purge|workspace-cleanup|data-loss)(?=$|[/_.-])/i
const DESTRUCTIVE_LINE =
  /\b(?:delete|remove|purge|discard)(?:Worktree|Workspace|Repo(?:sitory)?|Profile|StoredData|Checkpoint)\b|\b(?:fs(?:Promises)?\s*\.\s*)?(?:rm|rmSync)\s*\([^\n]*\brecursive\b|\b(?:rm|rmSync)\s*\(\s*(?:worktree|workspace|profile|repo|dataRoot)\w*/
const REMOTE_PATH =
  /^(?:src\/main\/(?:ssh\/|managed-server\/|runtime\/rpc\/(?:dispatcher|ws-transport|methods\/(?:terminal|agent-launch|remote-|shell)))|src\/shared\/browser-network-tunnel-protocol)|(?:^|[/_.-])(?:remote[-_.](?:exec(?:ution)?|command|process|launch|transport)|process[-_.]custody|ssh[-_.](?:exec|command|transport|tunnel))(?=$|[/_.-])/i
const REMOTE_LINE =
  /\b(?:executeRemoteCommand|spawnRemoteProcess|launchRemoteProcess|runRemoteCommand|sshExec|transferProcessCustody)\b/
const BROWSER_CUSTODY =
  /^src\/main\/(?:browser\/[^/]*(?:authorization|browser-session-permission-policy|browser-client-host-(?:command-authority|process-custody))|quirkyd\/[^/]*(?:sidecar-(?:identity|method-routing)|browser-startup))/

function startsWithAny(file, prefixes) {
  return prefixes.some((prefix) => file.startsWith(prefix))
}

function changedInput(entries, changedFiles, imports) {
  if (entries.some((path) => changedFiles.has(path))) {
    return true
  }
  for (const input of imports(entries)) {
    if (changedFiles.has(input)) {
      return true
    }
  }
  return false
}

export function platformScope({ files, lines, base, source, runtime, native, tooling, imports }) {
  const changed = new Set(files)
  let darwin = native || runtime || tooling
  let rust_native = false
  let quirkyd_browser = tooling
  let wire = false
  let localization = false
  let security = false
  let destructive = false
  let remote = false

  for (const file of changed) {
    const production = !NON_PRODUCTION.test(file)
    const productScript =
      production && SCRIPT.test(file) && /^(?:src|plugins|mobile\/(?:src|app|modules))\//.test(file)
    const hostBoundary =
      production && /^(?:src\/(?:main|shared)\/|mobile\/src\/transport\/)/.test(file)
    const edited = lines.get(file) ?? ''

    rust_native ||= startsWithAny(file, RUST_NATIVE_PREFIXES)
    darwin ||= production && (NATIVE_BINARY.test(file) || MAC_LIFECYCLE.test(file))
    darwin ||=
      productScript &&
      /^(?:src|plugins)\//.test(file) &&
      (MAC_NAME.test(file) || MAC_CAMEL_NAME.test(file) || MAC_LINE.test(edited)) &&
      !file.startsWith('src/renderer/src/i18n/')
    quirkyd_browser ||=
      startsWithAny(file, QUIRKYD_BROWSER_PREFIXES) || (productScript && BROWSER_CUSTODY.test(file))
    localization ||=
      LOCALIZATION_INPUT.test(file) ||
      (productScript &&
        /^src\/(?:main|renderer\/src)\//.test(file) &&
        TRANSLATION_LINE.test(edited))

    const migration = hostBoundary && MIGRATION_PATH.test(file)
    wire ||=
      (production || !file.startsWith('src/')) && startsWithAny(file, CROSS_VERSION_WIRE_PREFIXES)
    wire ||=
      file === 'config/scripts/wire-compat-baseline.mjs' ||
      file === 'config/scripts/latest-stable-release.mjs'
    wire ||=
      migration ||
      (hostBoundary && (WIRE_PATH.test(file) || (productScript && WIRE_LINE.test(edited))))
    security ||=
      ((hostBoundary || productScript) &&
        (SECURITY_PATH.test(file) || SECURITY_LINE.test(edited))) ||
      /(?:^|\/)entitlements[^/]*\.plist$/.test(file)
    destructive ||=
      migration ||
      (hostBoundary && DESTRUCTIVE_PATH.test(file)) ||
      (productScript && DESTRUCTIVE_LINE.test(edited))
    remote ||= hostBoundary && (REMOTE_PATH.test(file) || REMOTE_LINE.test(edited))
  }

  if (changed.size) {
    darwin ||= changedInput(listDarwinUnitFiles(process.cwd(), [base, source]), changed, imports)
    quirkyd_browser ||= changedInput([BROWSER_TEST], changed, imports)
    localization ||= changedInput(CATALOG_TOOLS, changed, imports)
  }
  return {
    darwin,
    rust_native,
    quirkyd_browser,
    wire: wire || remote,
    localization,
    security,
    destructive,
    remote
  }
}
