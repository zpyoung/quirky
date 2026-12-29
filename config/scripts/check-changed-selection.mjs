import { affectsLocalizationExtraction } from './localization-extraction-change-scope.mjs'
import { classifyPrJobs, isDocsOnlyPath } from './pr-code-change-scope.mjs'
import { listRatchetScripts } from './run-ratchets.mjs'

// Any of these can change what every check reports, so they select all of them.
const SELECT_ALL_FILES = new Set(['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'])
const SELECT_ALL_PREFIXES = ['config/scripts/check-changed', 'config/scripts/pr-code-change-scope']

// Mirrors forceRerunTriggers in config/vitest.config.ts: one such path in a `related` run selects
// every test, so locally these paths run only their own colocated tests.
const FULL_SUITE_TRIGGER =
  /(?:^|\/)(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|vitest\.config\.[^/]+|vite\.config\.[^/]+)$|(?:^|\/)(?:config|patches)\/|^src\/packages\//
const IMPORTABLE = /\.(?:[cm]?[jt]sx?|json|css|scss|svg|html|wasm|ya?ml|txt|sql)$/
const UNIT_TEST_FILE = /\.test\.[cm]?[jt]sx?$/
const COLOCATED_TEST_STEMS = new Map(
  ['selection', 'pass-cache', 'direct-tests', 'mobile-tests'].map((name) => [
    `config/scripts/check-changed-${name}.mjs`,
    'check-changed'
  ])
)

const SOURCE_ROOTS = ['src/', 'mobile/', 'tests/', 'config/']
const LOCALES = 'src/renderer/src/i18n/'

const RATCHET_INPUTS = {
  'check-e2e-typecheck-ratchet.mjs': ['tests/', 'config/tsconfig.e2e.json'],
  'check-focus-read-ratchet.mjs': ['src/renderer/src/', 'src/shared/'],
  'check-host-list-render-ratchet.mjs': ['src/renderer/src/'],
  'check-id-only-store-write-ratchet.mjs': ['src/main/persistence/'],
  'check-layout-writer-ratchets.mjs': ['src/main/', 'src/renderer/src/'],
  'check-main-sync-spawn-ratchet.mjs': ['src/main/', 'src/shared/', 'src/preload/'],
  'check-repo-host-read-ratchet.mjs': ['src/cli/', 'src/main/', 'src/shared/'],
  'check-runtime-electron-ratchet.mjs': ['src/main/', 'src/cli/', 'src/shared/'],
  'check-unproven-pty-retirement-ratchet.mjs': ['src/main/'],
  'check-worktree-id-composer-ratchet.mjs': ['src/', 'mobile/src/']
}

const RATCHET_SHARED_MODULES = new Set(['config/scripts/ratchet-baseline.mjs'])

/** The lint-only checks from package.json `lint`, keyed to the inputs they read. A check also runs when its own script changes. */
export const VERIFY_CHECKS = [
  {
    name: 'no orca strings',
    args: ['config/scripts/check-no-orca-strings.mjs'],
    matches: () => true
  },
  {
    name: 'rpc params catalog',
    args: ['config/scripts/generate-rpc-params-catalog.mjs', '--check'],
    inputs: ['src/main/runtime/rpc/', 'src/shared/']
  },
  {
    name: 'acp protocol',
    args: ['config/scripts/acp/generate-protocol.mjs', '--check'],
    inputs: ['src/main/acp/generated/', 'config/scripts/acp/']
  },
  {
    name: 'bundled skill guides',
    args: ['config/scripts/generate-bundled-skill-guides.mjs', '--check'],
    inputs: ['skills/', 'config/scripts/skill-stub-composition']
  },
  {
    name: 'skill bundle manifest',
    args: ['config/scripts/generate-skill-bundle-manifest.mjs'],
    inputs: ['skills/', 'resources/skills/']
  },
  {
    name: 'localization catalog',
    args: ['config/scripts/fork-localization-catalog-check.mjs'],
    inputs: ['src/renderer/', 'src/shared/', 'config/scripts/fork-localization-catalog-check']
  },
  {
    name: 'localization runtime catalog',
    args: ['config/scripts/generate-runtime-required-english-catalog.mjs'],
    inputs: [
      'src/renderer/',
      'src/shared/',
      'config/scripts/generate-runtime-required-english-catalog'
    ]
  },
  {
    name: 'localization coverage',
    args: ['config/scripts/audit-localization-coverage.mjs', '--check'],
    inputs: [
      'src/renderer/src/',
      'src/shared/',
      'config/localization-coverage-allowlist.json',
      'config/scripts/audit-localization-coverage'
    ]
  },
  {
    name: 'localization extraction',
    args: ['config/scripts/fork-localization-catalog-check.mjs', '--verify-extraction'],
    matches: (files, { readVersions }) => {
      const evidence = translationEvidence(readVersions)
      return files.some(
        (file) => affectsLocalizationExtraction([file]) && evidence.mayChangeExtractedKeys(file)
      )
    }
  },
  {
    name: 'reliability gates',
    args: ['config/scripts/check-reliability-gates.mjs'],
    inputs: ['config/reliability-gates.jsonc']
  },
  {
    name: 'node runtime pin',
    args: ['config/scripts/check-node-runtime-pin.mjs'],
    inputs: ['src/shared/node-runtime-pin.ts', 'config/scripts/node-dist-archive-name']
  },
  {
    name: 'mobile shared dependency versions',
    args: ['config/scripts/check-mobile-shared-dependency-versions.mjs'],
    inputs: ['mobile/package.json', 'mobile/pnpm-lock.yaml']
  },
  {
    name: 'readme local links',
    args: ['config/scripts/check-readme-local-links.mjs'],
    inputs: ['README.md', 'docs/readme/']
  },
  {
    name: 'process host imports',
    args: ['config/scripts/check-process-host-imports.mjs'],
    inputs: [...SOURCE_ROOTS, 'config/process-host-direct-import-baseline.txt']
  },
  {
    name: 'compat boundary imports',
    args: ['config/scripts/check-compat-boundary-imports.mjs'],
    inputs: SOURCE_ROOTS
  },
  {
    name: 'dead design-system classes',
    oxlint: ['--config', 'config/oxlint-dead-classes.json', 'src/renderer'],
    inputs: ['src/renderer/', 'config/oxlint-dead-classes.json']
  }
]

const TRANSLATION_USE = /\b(?:t|translate\w*)\(|useTranslation|i18n/
const KEY_LITERAL = /['"`]([A-Za-z][\w-]*(?:\.[\w-]+)+)['"`]/g
// a plain exported string may be a namespace that an unchanged consumer passes to useTranslation
const EXPORTED_STRING_CONSTANT =
  /\bexport\s+(?:const|default)\b[^;]*?['"`]|^\s*const\s+\w+\s*(?::[^=\n]+)?=\s*['"`]/m
const SCRIPT_SOURCE = /\.[cm]?[jt]sx?$/

function flattenCatalogKeys(value, prefix = '', keys = new Set()) {
  if (typeof value === 'string') {
    keys.add(prefix.replace(/_(?:zero|one|two|few|many|other)$/, ''))
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      flattenCatalogKeys(child, prefix ? `${prefix}.${key}` : key, keys)
    }
  }
  return keys
}

/** Extraction re-parses all of src/; a source naming no translation API and no catalog key, before or after, cannot move its result. */
function translationEvidence(readVersions) {
  let catalogKeys
  const namesCatalogKey = (text) => {
    if (catalogKeys === undefined) {
      const english = readVersions(`${LOCALES}locales/en.json`)[0]
      try {
        catalogKeys = english === null ? null : flattenCatalogKeys(JSON.parse(english))
      } catch {
        catalogKeys = null
      }
    }
    return (
      catalogKeys === null ||
      [...text.matchAll(KEY_LITERAL)].some((match) => catalogKeys.has(match[1]))
    )
  }
  return {
    mayChangeExtractedKeys(file) {
      if (!file.startsWith('src/') || !SCRIPT_SOURCE.test(file) || !readVersions) {
        return true
      }
      return readVersions(file).some(
        (text) =>
          text !== null &&
          (TRANSLATION_USE.test(text) ||
            EXPORTED_STRING_CONSTANT.test(text) ||
            namesCatalogKey(text))
      )
    }
  }
}

const STORYBOOK_ROOT = 'config/storybook/'
// Imported by the catalog's Mobile route fixture, independently of the mobile app.
const STORYBOOK_MOBILE_INPUTS = ['mobile/src/tasks/mobile-tasks-capability.ts']
const isStorybookMobileInput = (file) => STORYBOOK_MOBILE_INPUTS.includes(file)
const TYPECHECK_TEST_FILE = /\.(?:test|spec)\.[cm]?tsx?$/

// Project configs of run-typecheck-projects-in-parallel.mjs and the source trees whose types reach them.
const TYPECHECK_INPUTS = [
  {
    config: 'config/tsconfig.node.json',
    inputs: ['src/main/', 'src/preload/', 'src/relay/', 'src/shared/', 'src/types/', 'config/']
  },
  {
    config: 'config/tsconfig.tc.web.json',
    inputs: [
      'src/renderer/',
      'src/preload/',
      'src/shared/',
      'src/types/',
      'plugins/pi-bolt/src/chat-view/trajectory-inspector.tsx'
    ]
  },
  { config: 'config/tsconfig.tc.cli.json', inputs: ['src/cli/', 'src/shared/', 'src/main/'] },
  {
    config: 'config/storybook/tsconfig.json',
    matchesInput: isStorybookMobileInput,
    inputs: [
      STORYBOOK_ROOT,
      'config/build-plugins/markdown-parser-exports.ts',
      'plugins/',
      'resources/plugins/',
      'src/renderer/',
      'src/preload/',
      'src/shared/',
      'src/main/',
      'src/types/'
    ],
    accepts: (file) => file.startsWith(STORYBOOK_ROOT) || !TYPECHECK_TEST_FILE.test(file)
  },
  {
    config: 'src/packages/process-host/tsconfig.test.json',
    inputs: ['src/packages/process-host/']
  }
]
const TYPECHECK_ALL_PREFIXES = ['src/packages/', 'config/tsconfig', 'tsconfig.json']
const E2E_TYPECHECK_INPUTS = ['tests/', 'config/tsconfig.e2e.json']
// Renderer and Storybook both import JSON via resolveJsonModule.
const isTypedSource = (file) =>
  /\.[cm]?tsx?$/.test(file) ||
  (file.endsWith('.json') &&
    matchesPrefix(file, ['src/', STORYBOOK_ROOT, 'plugins/', 'resources/plugins/']))

function matchesPrefix(file, prefixes) {
  return prefixes.some((prefix) => file === prefix || file.startsWith(prefix))
}

// A script's stem also matches its tests and sibling modules (`check-readme-local-links*`).
function ownScriptStem(check) {
  return check.args?.[0].replace(/\.mjs$/, '')
}

export function selectTypecheckProjects(files) {
  if (
    files.some((file) => SELECT_ALL_FILES.has(file) || matchesPrefix(file, TYPECHECK_ALL_PREFIXES))
  ) {
    return TYPECHECK_INPUTS.map(({ config }) => config)
  }
  const typed = files.filter(isTypedSource)
  return TYPECHECK_INPUTS.filter(
    ({ config, inputs, accepts, matchesInput }) =>
      files.includes(config) ||
      typed.some(
        (file) => (accepts?.(file) ?? true) && (matchesPrefix(file, inputs) || matchesInput?.(file))
      )
  ).map(({ config }) => config)
}

export function needsE2eTypecheck(files) {
  return files.some(
    (file) =>
      SELECT_ALL_FILES.has(file) ||
      (matchesPrefix(file, E2E_TYPECHECK_INPUTS) && isTypedSource(file)) ||
      file === 'config/tsconfig.e2e.json'
  )
}

function listRatchetChecks(scriptsDir) {
  const scripts = new Set(listRatchetScripts(scriptsDir))
  // run-ratchets.mjs leaves this one to its own preflight step
  scripts.add('check-main-sync-spawn-ratchet.mjs')
  return [...scripts].sort().map((script) => ({
    name: script.replace(/^check-|\.mjs$/g, ''),
    args: [`config/scripts/${script}`],
    inputs: RATCHET_INPUTS[script] ?? SOURCE_ROOTS,
    matches: (files) =>
      files.some(
        (file) => /^config\/[^/]+-baseline\.txt$/.test(file) || RATCHET_SHARED_MODULES.has(file)
      )
  }))
}

function isSelected(check, files, context) {
  const stem = ownScriptStem(check)
  return (
    (stem !== undefined && files.some((file) => file.startsWith(stem))) ||
    files.some((file) => matchesPrefix(file, check.inputs ?? [])) ||
    (check.matches?.(files, context) ?? false)
  )
}

/** `related` paths are source files whose direct importers need testing; `colocated` are explicit test files. */
export function splitUnitTestInputs(files, listDirectory = () => []) {
  const related = files.filter(
    (file) => IMPORTABLE.test(file) && !FULL_SUITE_TRIGGER.test(file) && !isDocsOnlyPath(file)
  )
  const colocated = new Set()
  for (const file of files.filter((candidate) => FULL_SUITE_TRIGGER.test(candidate))) {
    if (UNIT_TEST_FILE.test(file)) {
      colocated.add(file)
      continue
    }
    const slash = file.lastIndexOf('/')
    const directory = file.slice(0, slash + 1)
    const stem = COLOCATED_TEST_STEMS.get(file) ?? file.slice(slash + 1).replace(/\.[^.]+$/, '')
    for (const name of listDirectory(directory).map(String)) {
      if (UNIT_TEST_FILE.test(name) && name.startsWith(`${stem}.`)) {
        colocated.add(directory + name)
      }
    }
  }
  return { related, colocated: [...colocated].sort() }
}

/** Decides which checks a set of changed paths needs; CI's classifier gates the expensive jobs. */
export function planChangedChecks(files, { scriptsDir, listDirectory, readVersions }) {
  const jobs = classifyPrJobs(files)
  const selectAll = files.some(
    (file) => SELECT_ALL_FILES.has(file) || matchesPrefix(file, SELECT_ALL_PREFIXES)
  )
  const checks = [...listRatchetChecks(scriptsDir), ...VERIFY_CHECKS]
  return {
    staticAnalysis: jobs.static_analysis,
    // The PR classifier skips desktop typechecks for mobile-only changes.
    typecheckProjects:
      jobs.typecheck || files.some(isStorybookMobileInput) ? selectTypecheckProjects(files) : [],
    e2eTypecheck: jobs.typecheck && needsE2eTypecheck(files),
    unitTests: jobs.test
      ? splitUnitTestInputs(files, listDirectory)
      : { related: [], colocated: [] },
    checks: jobs.static_analysis
      ? checks.filter((check) => selectAll || isSelected(check, files, { readVersions }))
      : []
  }
}
