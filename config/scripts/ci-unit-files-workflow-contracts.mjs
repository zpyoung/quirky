export const isWorkflowPath = (file) => file.startsWith('.github/workflows/')

// These tests read workflow YAML at runtime, including directory-wide and dynamic reads
// which an import graph cannot prove (especially when the changed YAML was deleted).
const ALL_WORKFLOW_CONTRACTS = [
  'ci-background-steps',
  'ci-closed-pr-cancellation',
  'ci-draft-pr-admission',
  'ci-pr-concurrency-keys',
  'pr-aggregate-gate',
  'pr-ready-check-gate'
]
const WORKFLOW_READERS = {
  'assert-github-release-is-draft': 'release-cut release-mac-build',
  'check-readme-local-links': 'pr',
  'check-root-directory-entries': 'pr',
  'ci-dependency-download-cache':
    'ci-cache-warmup mobile pr unit-tests unit-plan release-cut release-mac-build terminal-rendering-e2e',
  'ci-macos-release-cache': 'ci-cache-warmup release-mac-build',
  'ci-e2e-rerun': 'e2e',
  'ci-managed-ssh-execution': 'e2e pr',
  'ci-native-cache': 'e2e',
  'ci-unit-module-cache': 'unit-tests ci-diagnostics',
  'ci-unit-plan': 'pr unit-plan unit-tests',
  'ci-unit-selection': 'pr unit-plan unit-tests',
  'check-daemon-protocol-crossing': 'unit-wire-compat',
  'e2e-cli-artifact-capability': 'e2e',
  'generate-skill-bundle-manifest': 'release-cut',
  'headless-detector-compiler-cache': 'node-server-tests ci-cache-warmup',
  'mac-notarization-builder-contract': 'release-mac-build qualified-quirkyd-template',
  'mobile-release-check-scope': 'mobile',
  'mobile-test-change-scope': 'mobile',
  'mobile-typecheck-cache': 'mobile',
  'node-server-change-scope': 'node-server-tests',
  'node-server-concurrency': 'node-server-tests',
  'node-server-native-compat-scope': 'node-server-tests',
  'node-server-packaged-chat-selection': 'node-server-tests',
  'node-server-release-parallelism': 'node-server-tests ssh-hostile-hosts',
  'node-server-runners': 'node-server-tests',
  'package-electron-runtime-contract': 'release-cut release-mac-build',
  'pr-check-plan': 'pr',
  'pr-code-change-scope-format-route': 'pr',
  'pr-codex-unit-only-selection': 'pr',
  'pr-darwin-unit-scope': 'pr unit-darwin',
  'pr-platform-scope': 'pr unit-wire-compat unit-darwin',
  'pr-runtime-comparison': 'pr',
  'pr-merge-diff': 'pr',
  'pr-mac-release-scope':
    'pr chat-workflow-proof macos-updater-tests macos-packaged-startup local-modules-package release-javascript',
  'release-javascript-artifact': 'release-javascript macos-packaged-startup local-modules-package',
  'pr-tool-scope': 'pr local-checks ci-diagnostics',
  'wire-compat-baseline': 'unit-wire-compat',
  'pr-reference-selection': 'pr unit-plan',
  'pr-unit-workflow':
    'pr unit-plan unit-tests unit-darwin unit-wire-compat unit-selection-evidence',
  'qualified-quirkyd-template': 'qualified-quirkyd-template release-cut',
  'quirkyd-e2e-change-scope': 'computer-e2e ssh-hostile-hosts',
  'quirkyd-mobile-web-bundle': 'node-server-tests',
  'relay-era-ref-refusal-workflow': 'release-cut release-mac-build',
  'release-cut-token-permissions':
    'release-cut e2e terminal-rendering-e2e release-javascript release-mac-build qualified-quirkyd-template node-server-tests unit-plan unit-tests unit-darwin unit-wire-compat unit-selection-evidence macos-updater-tests pr-macos-admission chat-workflow-proof',
  'release-protected-main-push': 'release-cut',
  'required-pr-check-name': 'pr',
  'run-sandboxed-test-shards': 'unit-tests',
  'terminal-perf-dependency-preparation': 'terminal-perf',
  'zcode-credential-workflow': 'zcode-credential-contract'
}

export function workflowContractFiles(changed) {
  const paths = new Set(changed.filter(isWorkflowPath))
  if (!paths.size) {
    return []
  }
  const contracts = [...ALL_WORKFLOW_CONTRACTS]
  for (const [test, inputs] of Object.entries(WORKFLOW_READERS)) {
    if (inputs.split(' ').some((name) => paths.has(`.github/workflows/${name}.yml`))) {
      contracts.push(test)
    }
  }
  return contracts.map((name) => `config/scripts/${name}.test.mjs`).sort()
}
