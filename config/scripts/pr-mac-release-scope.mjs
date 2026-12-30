const BUNDLE =
  /^(?:\.github\/workflows\/(?:release-(?:cut|mac-build|javascript)|qualified-quirkyd-template)\.yml$|\.github\/actions\/(?:cache-macos-release-inputs|build-mobile-web-bundle)\/|electron\.vite\.config\.ts$|config\/electron-builder\.config\.cjs$|config\/build-plugins\/|config\/scripts\/(?:release-javascript-artifact|build-native-for-platform|build-[^/]*-macos|macos-(?:arm64|native-addon|cli-node-bundle)|pinned-node-downloads|packaged-quirkyd-template|sign-mac-app|verify-macos-|run-electron-vite-build|project-renderer-web-client|ci-packaged-native-helpers|verify-built-skills-cli)|resources\/)/
const SETUP =
  /^\.github\/actions\/(?:install-node-dependencies|install-mobile-dependencies|restore-pnpm-verification|prepare-native-runtime)\//
const LIFECYCLE =
  /^src\/main\/(?:startup\/|hang-watchdog\/|index\.ts$|app-lifecycle|window\/(?:main-window-state-lifecycle|dashboard-popout-window))|^src\/shared\/background-open-argv/
const UPDATE =
  /^(?:\.github\/workflows\/macos-updater-tests\.yml$|src\/main\/(?:updater|macos-update-running-instances|local-builds\/|cli\/packaged-cli-assets)|src\/shared\/(?:update-status-types\.ts$|local-build-compatibility-contract\.json$)|src\/cli\/runtime\/mac-packaged-cli|src\/packages\/process-host\/|native\/macos-shipit-scheduling\/|config\/scripts\/(?:macos-shipit-scheduling|macos-updater-lockfile-scope|verify-macos-candidate)|tests\/e2e\/macos-release-upgrade\.spec\.ts$)/
const STARTUP =
  /^(?:\.github\/workflows\/(?:macos-packaged-startup|local-modules-package)\.yml$|config\/electron-vite-target\.config\.cts$|tests\/e2e\/(?:macos-packaged-startup|packaged-(?:plugin-(?:pilots|swap)|issues|pipelines|workstreams|module-overrides|local-modules-[^/]+))\.spec\.ts$|tests\/e2e\/helpers\/(?:issues-pilot|pipelines-pilot|workstreams-pilot|local-modules-[^/]+|packaged-old-quirky|quirky-app)\.ts$|(?:src\/(?:main|shared)\/local-modules|config\/module-lab)\/)/
const MODULES =
  /^(?:\.github\/workflows\/(?:local-modules-package|macos-packaged-startup|release-javascript)\.yml$|config\/module-lab\/|config\/scripts\/(?:release-javascript-artifact\.mjs$|local-modules-[^/]*$|ci-packaged-native-helpers(?:\.test)?\.mjs$|(?:run-electron-vite-build|project-renderer-web-client)\.mjs$)|config\/(?:build-plugins\/renderer-react-compiler\.ts|electron-builder\.config\.cjs)$|electron\.vite\.config\.ts$|src\/(?:main|shared)\/local-modules\/|src\/(?:[^/]+\/)*(?:local-modules-|LocalModule)[^/]*$|src\/cli\/(?:handlers|specs)\/dev\.ts$|tests\/e2e\/(?:packaged-(?:module-overrides|local-modules-[^/]+)\.spec\.ts|helpers\/(?:local-modules-[^/]+|packaged-old-quirky|quirky-app)\.ts)$)/
const CHAT =
  /^(?:\.github\/workflows\/chat-workflow-proof\.yml$|tests\/e2e\/(?:plugin-workflow\.spec\.ts|helpers\/(?:workflow-(?:delivery|chat)|structured-claude-stub)\.ts)$|src\/main\/(?:plugins\/(?:plugin-(?:chat|workflow|artifact-validation)|.*provider)|(?:runtime\/agent-session|agent-session)\/)|src\/shared\/(?:plugins\/(?:chat-workflow|plugin-manifest)|rpc-contract\/agent-session-workflow|agent-session-wire)|src\/renderer\/src\/.*(?:chat.*(?:composer|workflow)|(?:composer|workflow).*chat)|plugins\/(?:[^/]*chat[^/]*|[^/]*workflow[^/]*)\/)/i
const REMOVAL =
  /^(?:\.github\/workflows\/chat-workflow-proof\.yml$|config\/plugin-projects\.json$|config\/tsconfig[^/]*\.json$|config\/scripts\/check-workflow-extraction\.mjs$|tests\/e2e\/plugin-(?:workflow|demo)\.spec\.ts$|plugins\/[^/]+\/quirky-plugin\.json$)/

export function macReleaseScope({ files, lines, runtime, native, tooling, imports, versions }) {
  const bundle = runtime || native || files.some((file) => BUNDLE.test(file) || SETUP.test(file))
  const lifecycle = files.some((file) => LIFECYCLE.test(file))
  const updates = files.some((file) => UPDATE.test(file))
  const chatSpecInputs = imports(['tests/e2e/helpers/workflow-delivery.ts'])
  const providers = new Set()
  for (const file of files) {
    const project = /^plugins\/([\w-]+)\//.exec(file)?.[1]
    if (project) {
      providers.add(project)
    } else if (file === 'config/plugin-projects.json') {
      for (const [, name] of (lines.get(file) ?? '').matchAll(/"([\w-]+)"/g)) {
        providers.add(name)
      }
    }
  }
  const deliversChat = [...providers].some((name) =>
    versions?.(`plugins/${name}/quirky-plugin.json`).some((text) =>
      /"chatWorkflows"|"chat\.workflows"|"workflowPanels"/.test(text)
    )
  )
  return {
    startup: bundle || lifecycle || updates || files.some((file) => STARTUP.test(file)),
    modules: files.some((file) => MODULES.test(file)),
    updater: bundle || lifecycle || updates,
    chat:
      bundle ||
      tooling ||
      deliversChat ||
      files.some(
        (file) =>
          CHAT.test(file) ||
          chatSpecInputs.has(file) ||
          (/^plugins\/[^/]+\/quirky-plugin\.json$/.test(file) &&
            /chatWorkflows|chat\.workflows|workflowPanels/.test(lines.get(file) ?? ''))
      ),
    removal: tooling || files.some((file) => REMOVAL.test(file) || SETUP.test(file))
  }
}
