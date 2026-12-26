import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { STANDIN_MODEL_ID } from './probe-run.mjs'
import { startStandin } from './standin-model.mjs'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const PLUGIN_DIR = path.join(ROOT, 'plugins', 'pi-bolt')
const SDK_ENTRY = path.join(ROOT, 'src/packages/plugin-sdk/harness-bridge.js')
const HARNESS_ID = 'pi-bolt'
const FIRST_CHAT = 'harness-bridge-session'
/** The credential every request carries, for checks that it shows up nowhere else. */
export const STANDIN_KEY = 'standin-credential-canary'
const WAIT_LIMIT_MS = 20_000
/** Which workspace a chat of each kind belongs to. */
export const WORKSPACE_IDS = { folder: 'folder:folder-1', 'git-worktree': 'repo-1::/project' }

// The parts a real chat start runs through, from the app's own source.
const HOST_SOURCE = `
export { createPluginApprovals } from './src/main/plugins/plugin-approvals'
export { installPluginAgentRegistration } from './src/main/plugins/plugin-agent-registration'
export { pluginPiRpcRuntimeRegistration } from './src/main/pi/rpc-runtime-registration'
export { createHostCheckPlan } from './src/main/native-chat/check-plan/host-check-plan'
export { createStructuredAgentRoster } from './src/main/runtime/structured-agent-roster'
export { createStructuredAgentEnvironmentResolvers } from './src/main/runtime/structured-agent-shell-environment'
export { createStructuredAgentSessionDispatchFollowUps } from './src/main/runtime/structured-agent-session-dispatch-followups'
export { openTestAgentSessionRecordStore } from './src/main/runtime/agent-session-record-store-test-harness'
export { closeTestJournalHostDatabases, openTestJournalHostDatabase } from './src/main/native-chat/agent-session-journal/journal-host-database-test-support'
export { closeProviderTimelineRigs, openProviderTimelineRig } from './src/main/native-chat/agent-session-timeline/provider-timeline-assembler-test-support'
export { fingerprintPluginConsent } from './src/shared/plugins/plugin-consent-fingerprint'
export { pluginManifestSchema } from './src/shared/plugins/plugin-manifest'
export { pluginAgentId } from './src/shared/plugins/plugin-agent-id'
export { createHostChatContext } from './src/main/native-chat/chat-context/host-chat-context'
export { createHostProjectKnowledge } from './src/main/native-chat/project-knowledge/host-project-knowledge'
export { knowledgeChangeSchema } from './src/shared/project-knowledge/project-knowledge'
export { workspaceKnowledgeProject } from './src/main/runtime/workspaces/workspace-knowledge-project'
export { HarnessBridgeRecords } from './src/main/pi/harness-bridge/harness-bridge-records'
export { replayableEdits } from './src/main/pi/harness-bridge/edit-replay'
export { createHostTurnUndo } from './src/main/native-chat/turn-review/undo/turn-undo-host'
export { TurnUndoRecords } from './src/main/native-chat/turn-review/undo/turn-undo-records'
export { TurnUndos } from './src/main/native-chat/turn-review/undo/turn-undos'
export { FileChangeNotes } from './src/main/native-chat/turn-review/revert/file-change-notes'
export { createHostTurnReview } from './src/main/native-chat/turn-review/snapshots/host-turn-review'
export { createHostTurnObserver } from './src/main/native-chat/agent-session-wire/host-turn-observer'
export { createStructuredAgentSessionRewindCheckpoints } from './src/main/native-chat/checkpoints/rewind-checkpoint-host'
export { workspaceRestoreFence } from './src/main/native-chat/checkpoints/workspace-restore-fence'
export { readTurnChangesReview } from './src/shared/turn-changes-review'
export { packPlugin } from './src/cli/plugin-build'
export { discoverPlugins } from './src/main/plugins/plugin-discovery'
export { HARNESS_MODULE_CONTRACTS } from './src/shared/harness-bridge/harness-module-contracts'
export { invokePluginCommand } from './src/main/plugins/plugin-command-invocation'
export { pluginHarnessCapabilities, pluginHarnessSources } from './src/main/plugins/plugin-harness-capabilities'
export { PluginService } from './src/main/plugins/plugin-service'
export { PluginExecutionLeaseRegistry } from './src/main/plugins/plugin-execution-leases'
export { createExecutionSnapshotsHost } from './src/main/plugins/plugin-execution-snapshot-owner'
export { PluginOwnerApprovalBroker } from './src/main/plugins/plugin-owner-approvals'
export { fixtureMap, MAP_FILE, mappedFiles, original } from './tests/e2e/helpers/ownership-map-fixture'
export { installPluginFromLocalPath } from './src/main/plugins/plugin-install'
export { forkLanguageServer, languageServerInstalled } from './src/main/language-navigation/language-server-fork'
export { WorkspaceLanguageServers } from './src/main/language-navigation/workspace-language-servers'
export { PluginLanguageNavigation } from './src/main/plugins/plugin-language-navigation'
export { chatTurnTraces } from './src/main/trace-observation/chat-turn-trace'
export { chatReviewLink, chatReviewNoticeBody } from './src/shared/native-chat-review'
export { observedChatCollection } from './src/main/trace-observation/observed-chat-collection'
export { TraceObservationService } from './src/main/trace-observation/trace-observation-service'
export { traceCostReport } from './src/main/trace-observation/trace-cost-report'
export { workEvidenceOwner } from './src/main/plugins/plugin-work-evidence-owner'
export { PluginWorkEvidence } from './src/main/plugins/plugin-work-evidence'
export { authorizeSource } from './src/main/plugins/plugin-source-identity'
export { trajectdbTraceExport } from './src/main/trajectory-store/trajectdb-trace-export'
export { createTrajectoryStoreOwner } from './src/main/trajectory-store/trajectory-store-owner'
export { apiKeyFile, ensureApiKey } from './src/main/trajectory-store/trajectory-store-settings'
export { createHostViews } from './src/main/native-chat/agent-session-wire/structured-agent-session-view-publishing'
export { projectChatTurns } from './src/renderer/src/components/chat/chat-turns'
export { projectStructuredItemsToNativeChat } from './src/shared/structured-agent-session-projection'
export { structuredAgentSessionCommandTurn } from './src/shared/structured-agent-session-command-turn-identity'
export { AGENT_SESSION_RESTART_CONTINUATION_MESSAGE } from './src/shared/agent-session-restart-continuation'
export { agentJournalSubmissionKey } from './src/shared/agent-session-journal-item-key'
export { AgentSessionRecoveryCapsule } from './src/main/runtime/agent-session-recovery-capsule'
export { StructuredAgentRegistry } from './src/main/native-chat/agent-session-wire/structured-agent-registry'
export { StructuredAgentSessionAdapterRouter } from './src/main/native-chat/agent-session-wire/structured-agent-session-adapter-router'
export { StructuredAgentSessionHost } from './src/main/native-chat/agent-session-wire/structured-agent-session-host'
export { claudeAndCodexAgents } from './src/main/native-chat/agent-session-wire/structured-agent-session-adapter-router-test-support'
export { codexProviderHandle } from './src/shared/agent-session-provider-handle-encoding'
export { createStructuredAgentSessionLifecycleDelivery } from './src/main/runtime/structured-agent-session-lifecycle-delivery'
export { createStructuredAgentSessionOwnerProbe } from './src/main/runtime/structured-agent-session-owner-probe'
export { createStructuredAgentSessionRosterHost } from './src/main/runtime/structured-agent-session-roster-host'
export { hostTestAttachParams } from './src/main/native-chat/agent-session-wire/structured-agent-session-host-test-data'
export { LIFECYCLE_STORIES, playLifecycleStory } from './src/shared/delegation/delegation-lifecycle-stories'
export { ledgerLifecycle } from './src/main/native-chat/delegation/delegation-ledger.test-support'
export { DelegationLedger } from './src/main/native-chat/delegation/delegation-ledger'
export { installHostConsults } from './src/main/native-chat/consult/consult-runtime-wiring'
export { initQuirkyProfilePaths } from './src/main/quirky-profiles/profile-storage-paths'
export { setAppEnvironment } from './src/shared/app-environment'
export { setStructuredAgentSessionHost } from './src/main/native-chat/agent-session-wire/structured-agent-session-registry'
export { readAgentJournalTurn } from './src/shared/agent-session-turn-record'
export { createStructuredAgentSessionOperationId, structuredAgentSessionPayloadFingerprint } from './src/shared/structured-agent-session-mutation'
`

// What an older Quirky does with a plugin folder, and how its clients read a chat.
const RELEASED_SOURCE = `
export { discoverPlugins } from './src/main/plugins/plugin-discovery'
export { AgentJournalRenderItemSchema } from './src/shared/agent-session-journal-schemas'
`

/** Code from the Quirky source in `resolveDir` as one module, written to `outfile`. */
export async function loadQuirky(contents, resolveDir, outfile, plugins = []) {
  await build({
    stdin: { contents, resolveDir, loader: 'ts' },
    nodePaths: [path.join(ROOT, 'node_modules')],
    bundle: true,
    platform: 'node',
    // The CommonJS entry of one parser loads its parts by a path a bundle can't follow.
    mainFields: ['module', 'main'],
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    logLevel: 'error',
    plugins,
    outfile
  })
  return createRequire(import.meta.url)(outfile)
}

/** The host's own code, built in `folder`. A check can swap a file of it with `plugins`. */
export const loadHost = (folder, plugins) =>
  loadQuirky(HOST_SOURCE, ROOT, path.join(folder, 'host.cjs'), plugins)

/** An older release of Quirky from its unpacked source: its code, version and Pi-Bolt manifest. */
export async function loadReleasedQuirky(source, folder) {
  const read = (file) => JSON.parse(readFileSync(path.join(source, file), 'utf8'))
  return {
    ...(await loadQuirky(RELEASED_SOURCE, source, path.join(folder, 'released.cjs'))),
    version: read('package.json').version,
    piBoltManifest: read('plugins/pi-bolt/quirky-plugin.json')
  }
}

/** The Pi-Bolt plugin as `quirky plugin pack` of `version` releases it, in `folder`. */
export const packPiBolt = (host, version, folder) =>
  packShippedPlugin(host, HARNESS_ID, version, folder)

/** Any plugin of this checkout, packed with the checkout's own dependencies. */
export async function packShippedPlugin({ packPlugin }, id, version, folder) {
  const project = path.join(folder, 'project')
  cpSync(path.join(ROOT, 'plugins', id), project, {
    recursive: true,
    filter: (file) => !['node_modules', 'sdk', '.quirky'].includes(path.basename(file))
  })
  cpSync(path.dirname(SDK_ENTRY), path.join(project, 'sdk'), { recursive: true })
  mkdirSync(path.join(project, 'node_modules/@quirky'), { recursive: true })
  symlinkSync(path.join(project, 'sdk'), path.join(project, 'node_modules/@quirky/plugin-sdk'))
  symlinkSync(path.join(ROOT, 'node_modules/esbuild'), path.join(project, 'node_modules/esbuild'))
  // A packed plugin may only hold code from its own folder.
  for (const name of ['node_modules/zod', 'node_modules/yaml']) {
    cpSync(realpathSync(path.join(ROOT, name)), path.join(project, name), { recursive: true })
  }
  const { path: packed } = await packPlugin(project, version)
  const release = path.join(folder, 'release')
  cpSync(packed, release, { recursive: true })
  rmSync(packed, { recursive: true, force: true })
  return release
}

/** The extension of a plugin that `packPiBolt` released. */
export const releasedExtension = (release) =>
  readFileSync(path.join(release, 'extension/index.mjs'), 'utf8')

/** The same for checks that need nothing else of the released plugin. */
export async function shippedExtension(host) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-shipped-extension-'))
  try {
    return releasedExtension(await packPiBolt(host, '2026.1.0', folder))
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

/** An extension that misbehaves on purpose, over the plugin's own modules and SDK. */
export async function buildExtension(source) {
  const { outputFiles } = await build({
    stdin: { contents: source, resolveDir: path.join(PLUGIN_DIR, 'src/extension') },
    alias: {
      '@quirky/plugin-sdk/harness-bridge': SDK_ENTRY,
      '@quirky/plugin-sdk/trajectory-fingerprint': path.join(
        path.dirname(SDK_ENTRY),
        'trajectory-fingerprint.js'
      ),
      '@quirky/plugin-sdk/check-results': path.join(path.dirname(SDK_ENTRY), 'check-results.js')
    },
    bundle: true,
    platform: 'neutral',
    external: ['node:*'],
    format: 'esm',
    target: 'es2022',
    logLevel: 'error',
    write: false
  })
  return outputFiles[0].text
}

const CHECK_READ = 'check-read'

/** How a stand-in check starts: like a real one it lasts until Quirky has read the files, which on
 *  a slow disk takes longer than any fixed time. A run that Quirky doesn't follow goes on after 5 s. */
export const LASTS_AS_A_CHECK = `sleep 0.5
tries=0
until [ -e "$HOME/${CHECK_READ}" ] || [ $tries -ge 90 ]; do sleep 0.05; tries=$((tries + 1)); done
rm -f "$HOME/${CHECK_READ}"
`

/** Gives up `limitMs` after the start or, where `movedAt` tells of any, the last sign of progress. */
export async function eventually(what, read, limitMs = WAIT_LIMIT_MS, movedAt = () => 0) {
  const from = Date.now()
  let value = await read()
  while (!value) {
    if (Date.now() - Math.max(from, movedAt()) > limitMs) {
      throw new Error(`waited too long for ${what}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
    value = await read()
  }
  return value
}

/** Every file under `folder` with its contents. */
function readTree(folder) {
  return Object.fromEntries(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name))
      .toSorted()
      .map((file) => [path.relative(folder, file), readFileSync(file, 'utf8')])
  )
}

/** Commits every file in `folder`; `init` makes it a repository first. */
export function commitAll(folder, init) {
  const as = ['-c', 'user.name=Quirky Test', '-c', 'user.email=quirky@example.test']
  // No background maintenance on probe-owned repos: its transient lock files
  // would race the tree reads and assertions below.
  const calm = ['-c', 'maintenance.auto=false']
  for (const args of [
    ...(init ? [[...calm, 'init', '--quiet']] : []),
    [...calm, 'add', '--all'],
    [...calm, ...as, 'commit', '--quiet', '--message', 'change']
  ]) {
    execFileSync('git', args, { cwd: folder })
  }
}

/** A git worktree with one commit, beside the repository it belongs to. */
function addWorktree(root) {
  const repository = path.join(root, 'repository')
  const worktree = path.join(root, 'project')
  mkdirSync(repository)
  writeFileSync(path.join(repository, 'README.md'), 'a repository\n')
  commitAll(repository, 'init')
  execFileSync('git', ['-c', 'maintenance.auto=false', 'worktree', 'add', '--quiet', worktree], {
    cwd: repository,
    stdio: 'ignore'
  })
  return worktree
}

/** The user's own extension: it must keep working, and it gives a case two commands to use. */
const USER_EXTENSION = `
export default (pi) => {
  pi.on('session_start', (_event, ctx) => ctx.ui.setStatus('mine', 'own extension running'))
  pi.registerCommand('load-again', { description: '', handler: async (_args, ctx) => { await ctx.reload() } })
  pi.registerCommand('new-session', { description: '', handler: async (_args, ctx) => { await ctx.newSession() } })
}
`

/** One more extension of the user's, whose command goes back to an answer, the first unless told. */
export const BRANCHES_BACK = `
export default (pi) => {
  pi.registerCommand('branch-back', { description: '', handler: async (reply, ctx) => {
    const replies = ctx.sessionManager.getEntries().filter(({ message }) => message?.role === 'assistant')
    await ctx.navigateTree(replies[Number(reply)].id)
    ctx.ui.setStatus('branched', 'back at ' + Date.now())
  } })
}
`
export async function branchBack(chat, reply = 0) {
  const returned = async () => (await chat.agentData('status:branched'))?.head
  const before = await returned()
  await chat.send(`/branch-back ${reply}`, async () => (await returned()) !== before)
}

/**
 * One chat of the Pi-Bolt plugin on a host of its own: real approvals, launch, session and
 * journal over the real program, with a local stand-in for the model.
 *
 * `reportedVersion` makes the program name another version, as a release nobody tested would.
 * `files` are the workspace's files, by path, before the chat opens; `repository` commits them.
 * Those in `bin` can be run.
 * `released` is the manifest of an older Pi-Bolt plugin to use instead of this one.
 * `userExtension` is the code of the user's own extension, and `ownExtension` one more of theirs.
 * `capabilities` is what the host lets the chat read, and `workspaceKind` is `folder` unless given.
 * `worktree` runs the chat in a real git worktree. Without `showsViews` it has no host that can show
 * a view.
 * `keepRecentTokens` is how much of the conversation a compaction leaves alone.
 * `api` is the format of the model requests; in any but the default the model can only refuse them.
 * `anyFormat` lets a chat that starts in the default format go on in another with `speak`.
 * `model` adds to what Pi knows of the stand-in.
 * `contextResources` stands in for Project Resources: it answers a chat's resource entries, and
 * `knowledgeSources` what became of the ones the project's knowledge was taken from.
 * `signIn` is the agent folder of a signed-in Pi-Bolt, with the arguments that pick its model. The
 * chat then talks to that provider, and nothing here writes to the folder.
 * `openWith` opens the chat instead, over the same program, plugin, store and records.
 * `chatTurnTrace` is what the host's Observe says of a turn.
 * `earlierRoot` is the `root` of a host whose process died, to start again over what it stored.
 */
export async function openHost(
  host,
  {
    command,
    extension,
    reply,
    reportedVersion,
    released,
    userExtension = USER_EXTENSION,
    ownExtension,
    capabilities = { plugins: null },
    worktree = false,
    workspaceKind = worktree ? 'git-worktree' : 'folder',
    showsViews = true,
    sessionId: firstChat = FIRST_CHAT,
    files = {},
    repository,
    keepRecentTokens,
    contextResources,
    chatTurnTrace,
    knowledgeSources,
    api = 'anthropic-messages',
    anyFormat = api !== 'anthropic-messages',
    contextWindow = 200_000,
    model: modelTraits,
    signIn,
    openWith,
    earlierRoot
  }
) {
  const root = earlierRoot ?? realpathSync(mkdtempSync(path.join(tmpdir(), 'quirky-bridge-')))
  const folder = (name) => {
    mkdirSync(path.join(root, name), { recursive: true })
    return path.join(root, name)
  }
  const rootDir = folder('plugin/extension') && path.join(root, 'plugin')
  const [ownAgentDir, bin] = ['agent', 'bin'].map(folder)
  const agentDir = signIn?.folder ?? ownAgentDir
  const project = worktree ? addWorktree(root) : folder('project')
  const ownExtensions = folder('agent/extensions')
  const launchLog = path.join(root, 'launches')
  const program = path.join(bin, HARNESS_ID)
  const standin = await startStandin(reply, { anyFormat })
  const extensionFile = path.join(rootDir, 'extension/index.mjs')

  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(project, name)), { recursive: true })
    writeFileSync(path.join(project, name), content, {
      mode: name.startsWith('bin/') ? 0o755 : 0o644
    })
  }
  if (repository) {
    commitAll(project, 'init')
  }
  writeFileSync(extensionFile, extension)
  writeFileSync(path.join(ownExtensions, 'mine.js'), userExtension)
  if (ownExtension) {
    writeFileSync(path.join(ownExtensions, 'more.js'), ownExtension)
  }
  writeFileSync(
    program,
    [
      '#!/bin/sh',
      `printf '%s\\n' "$*" >> '${launchLog}'`,
      ...(reportedVersion
        ? [
            `[ "$1" = --version ] && { '${command}' --version | sed 's/Pi-Bolt [^,]*/Pi-Bolt ${reportedVersion}/'; exit; }`
          ]
        : []),
      ...(signIn
        ? [`[ "$1" = --version ] || set -- "$@" ${signIn.args.map((arg) => `'${arg}'`).join(' ')}`]
        : []),
      `exec '${command}' "$@"`
    ].join('\n')
  )
  chmodSync(program, 0o755)
  const model = {
    id: STANDIN_MODEL_ID,
    name: 'Stand-in',
    contextWindow,
    maxTokens: 8192,
    ...modelTraits
  }
  const settings = {
    defaultProvider: 'standin',
    defaultModel: STANDIN_MODEL_ID,
    ...(keepRecentTokens ? { compaction: { keepRecentTokens } } : {})
  }
  writeFileSync(path.join(ownAgentDir, 'settings.json'), JSON.stringify(settings))
  const speak = (format) =>
    writeFileSync(
      path.join(ownAgentDir, 'models.json'),
      JSON.stringify({
        providers: {
          standin: {
            baseUrl: standin.url,
            apiKey: STANDIN_KEY,
            api: format,
            models: [model]
          }
        }
      })
    )
  speak(api)
  const ownFiles = () => ({
    extensions: readTree(ownExtensions),
    settings: readFileSync(path.join(ownAgentDir, 'settings.json'), 'utf8')
  })
  const before = ownFiles()
  const projectBefore = JSON.stringify(readTree(project))

  const shipped =
    structuredClone(released) ??
    JSON.parse(
      readFileSync(path.join(PLUGIN_DIR, 'quirky-plugin.json'), 'utf8').replace(
        '__FIRST_V2_HOST__',
        '0.0.0'
      )
    )
  delete shipped.contributes.agentHarnesses[0].icon
  const manifest = host.pluginManifestSchema.parse(shipped)
  const pluginKey = `${manifest.publisher}.${manifest.id}`
  const plugin = {
    pluginKey,
    rootDir,
    manifest,
    consentFingerprint: host.fingerprintPluginConsent(manifest, rootDir),
    contentHash: null,
    isDev: false
  }
  const environment = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: root,
    PI_CODING_AGENT_DIR: agentDir,
    PI_OFFLINE: '1'
  }
  let stored = {}
  const approvals = host.createPluginApprovals({
    options: {
      approvalStore: { read: () => stored, write: (next) => (stored = next) },
      resolveLoginShellEnv: async () => environment
    },
    getDiscovered: () => [plugin],
    findValidPlugin: () => plugin,
    activationState: () => 'approved',
    onChanged: () => () => {}
  })
  const decide = async (kind, choice = {}, decision = 'approve') => {
    const row = (await approvals.rows()).find((entry) => entry.subject.kind === kind)
    await approvals.decide({
      pluginKey,
      subject: row.subject,
      reviewedFingerprint: row.fingerprint,
      decision,
      ...choice
    })
  }
  await decide('agent')
  const roster = host.createStructuredAgentRoster()
  const installed = host.installPluginAgentRegistration({
    approvals,
    roster,
    createPiRpcRegistration: (profile) => host.pluginPiRpcRuntimeRegistration(profile, capabilities)
  })
  await installed.reconcile()
  const agent = host.pluginAgentId(pluginKey, HARNESS_ID)

  const stateDirectory = path.join(root, 'state')
  const log = []
  const logger = {
    warn: (message, fields) => log.push(`${message} ${fields?.error ?? ''}`),
    error: (message, fields) => log.push(`${message} ${fields?.error ?? ''}`)
  }
  const store = await host.openTestAgentSessionRecordStore(stateDirectory)
  const journalDatabase = host.openTestJournalHostDatabase(stateDirectory)
  const harnessRecords = new host.HarnessBridgeRecords(() => journalDatabase)
  // The host makes its tables on first use, and the trigger needs them there.
  harnessRecords.unconfirmedCommands('')
  // Notes each command as the host stores it, which is before it is sent.
  journalDatabase.db.exec(`
    CREATE TABLE IF NOT EXISTS proof_commands (params TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS proof_command AFTER INSERT ON journal_harness_commands
      BEGIN INSERT INTO proof_commands VALUES (NEW.params); END;`)
  const chats = []
  let workspace = project
  /** Chats of the same host that work somewhere else, by workspace. */
  const elsewhere = new Map()
  let workspaceHeld = Promise.resolve()
  const resolveWorkspacePath = async (id) => {
    await workspaceHeld
    return elsewhere.get(id) ?? workspace
  }
  const catalog = {
    getProjects: () => [{ id: 'project-1', displayName: 'Importer', sourceRepoIds: ['repo-1'] }],
    getFolderWorkspaces: () => [
      { id: 'folder-1', name: 'Importer folder' },
      { id: 'folder-2', name: 'Something else' }
    ],
    getWorktreeMeta: () => undefined
  }
  let checks
  let views
  const startObservers = () => {
    checks = host.createHostCheckPlan(() => ({
      store,
      journalDatabase,
      resolveWorkspacePath,
      logger,
      chatTurnTrace
    }))
    const chatOf = (id) => chats.find(({ sessionId }) => sessionId === id)
    const adapter = { showsReports: (id) => chatOf(id).adapter.showsReports(id) }
    views = host.createHostViews(
      () => ({ deps: { store, logger, adapter }, conversation: async (id) => chatOf(id) }),
      checks
    )
    chats.forEach(({ observe }) => observe())
  }
  startObservers()
  // Makes the table, which is the first sign of a run whose files Quirky has read.
  checks.forget('')
  let runsRead = 0
  const noteReadRuns = setInterval(() => {
    if (journalDatabase.isClosed) {
      clearInterval(noteReadRuns)
      return
    }
    const { latest } = journalDatabase.db
      .prepare(
        "SELECT MAX(rowid) AS latest FROM journal_check_results WHERE record_id NOT LIKE 'ci:%'"
      )
      .get()
    if (latest > runsRead) {
      runsRead = latest
      writeFileSync(path.join(root, CHECK_READ), '')
    }
  }, 20)
  noteReadRuns.unref()

  const openChat = async (sessionId, workspaceId = WORKSPACE_IDS[workspaceKind]) => {
    await store.reserveOwner({
      sessionId,
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId,
        workspaceKind: workspaceId.startsWith('folder:') ? 'folder' : 'git-worktree'
      },
      provider: agent,
      accountHome: { variable: 'PI_CODING_AGENT_DIR', path: agentDir },
      expectedFence: null,
      spawnToken: 'spawn-1',
      claimKeyId: 'key-1',
      handoffOperationId: null,
      probe: { outcome: 'reservation-unused' },
      operation: {
        callerKey: 'client-1',
        operationId: `1800000000000-${String(chats.length + 1).padStart(32, '0')}`,
        fingerprint: 'create'
      },
      now: 1_800_000_000_000
    })
    let chain = []
    const rig = await host.openProviderTimelineRig({ agent, sessionId })
    const context = {
      deps: {
        ...(contextResources ? { contextResources } : {}),
        stateDirectory,
        hostId: 'local',
        claimKeyId: 'key-1',
        resolveWorkspacePath,
        resolveLaunchArgs: () => [],
        readProcessStartTime: async () => 1,
        logger
      },
      journalDatabase,
      store: {
        getRecord: (id) => ({ ...store.getRecord(id), providerHandleChain: chain }),
        pinLaunchDirectory: (...args) => store.pinLaunchDirectory(...args)
      },
      environment: host.createStructuredAgentEnvironmentResolvers({
        resolveEnvironment: async () => environment
      }),
      deliverLifecycle: () => {},
      followUps: host.createStructuredAgentSessionDispatchFollowUps({ host: () => null, logger }),
      host: () => ({
        checkPlan: checks,
        projectKnowledge,
        changeOwnership: { of: () => null },
        views: { reports: () => (showsViews ? views.reports(sessionId) : null) },
        publishChildWorkEvidence: () => {}
      })
    }
    // As the real host does: told of every commit, whether or not a module is on.
    const moreObservers = []
    let readyToSend = async () => {}
    let committedAt = 0
    const observe = () => {
      committedAt = Date.now()
      moreObservers.forEach((tell) => tell())
      checks.observe(sessionId, rig.journal)
      views.observe(sessionId, rig.journal)
    }
    const adapter = roster.find(agent).createAdapter(context)
    chats.push({ sessionId, journal: rig.journal, adapter, observe })
    rig.journal.observeCommits(observe)
    observe()
    const hostDeps = () => ({
      store,
      adapter,
      journalDatabase,
      logger,
      contextResources,
      knowledgeSources,
      resolveWorkspacePath,
      resolveWorkspaceProject: (id) => host.workspaceKnowledgeProject(catalog, id)
    })
    const chatContext = host.createHostChatContext(hostDeps, harnessRecords, (id) =>
      projectKnowledge.next(id)
    )
    const projectKnowledge = host.createHostProjectKnowledge(hostDeps, {
      reports: harnessRecords,
      checks: (id) => checks.of(id),
      instructions: chatContext.instructions,
      sent: chatContext.knowledgeSent
    })
    let messages = 0

    const statusRows = async () =>
      (await rig.rows()).flatMap(({ body }) =>
        body.kind === 'status' && body.presentation?.startsWith('harness-') ? [body.text] : []
      )
    const endedTurns = async () => (await rig.turns()).filter((turn) => turn.state !== 'running')
    const agentData = async (key) => {
      const row = (await rig.rows()).findLast(
        ({ body }) => body.kind === 'agent-data' && body.key === key
      )
      return row?.body.removed ? undefined : row?.body.payload
    }

    return {
      log,
      sessionId,
      record: () => store.getRecord(sessionId),
      views: () => views.reports(sessionId),
      projectUnchanged: () => JSON.stringify(readTree(project)) === projectBefore,
      /** Quirky's own reading of the chat's checks, which needs no module. */
      checks: () => checks.of(sessionId),
      /** What a restarted Quirky does: it knows only what the last one stored. */
      restartChecks: startObservers,
      extensionFile,
      /** Keeps this Quirky from reaching the workspace until the answer is called, as a slow disk
       *  would. The program isn't held. */
      holdWorkspace() {
        const { promise, resolve } = Promise.withResolvers()
        workspaceHeld = promise
        return resolve
      },
      /** The format of the model requests from the next start on. */
      speak,
      /** The chat's records on this host. */
      database: journalDatabase.db,
      /** What the chat's own host is made of, to put one more part of it on. */
      parts: {
        store,
        journal: rig.journal,
        adapter,
        journalDatabase,
        resolveWorkspacePath,
        logger,
        /** The checks as of the last restart. */
        checkPlan: () => checks
      },
      onCommit: (tell) => moreObservers.push(tell),
      /** What a send waits for, as the host waits for its snapshot. */
      beforeSend: (wait) => (readyToSend = wait),
      decide,
      statusRows,
      agentData,
      rows: () => rig.rows(),
      /** Writes one row beside what the agent does, as another part of the host would. */
      append: (name, body) =>
        rig.journal.appendItem({ provider: 'quirky', clientMessageId: name }, body, {
          fence: 1,
          turnScope: { kind: 'thread' }
        }),
      approvalKinds: async () => (await approvals.rows()).map(({ subject }) => subject.kind),
      async start() {
        const acquired = await adapter.acquire({
          identity: {
            sessionId,
            workspaceId,
            hostId: 'local',
            agent,
            providerHandle: null
          },
          fence: 1,
          spawnToken: 'spawn-1',
          options: {},
          events: rig.eventSink
        })
        const { link } = await adapter.open({
          sessionId,
          fence: 1,
          acquisitionGeneration: acquired.acquisitionGeneration,
          signal: new AbortController().signal
        })
        chain = [...chain, link]
      },
      async stop() {
        // Linux can prove the program's exit but not its children's, which the host accepts too.
        await adapter.closeSession(sessionId).catch((error) => {
          if (!/root exit observed/.test(error.message)) {
            throw error
          }
        })
        await adapter.drainObservedExits()
        adapter.acknowledgeSessionRelease(sessionId)
      },
      /** Sends one message and waits for the turn it opens to succeed, or for `until`. */
      async send(text, until, id) {
        messages += 1
        const clientMessageId = id ?? `message-${messages}`
        const already = (await endedTurns()).length
        await readyToSend(clientMessageId)
        await adapter.dispatch({
          sessionId,
          clientMessageId,
          fence: 1,
          body: { role: 'user', blocks: [{ type: 'text', text }] }
        })
        const turn = await eventually(
          `the end of "${text}"`,
          until ?? (async () => (await endedTurns())[already]),
          // A slow disk stretches a long turn past any limit on the whole of it.
          WAIT_LIMIT_MS,
          () => committedAt
        ).catch(async (error) => {
          const state = { turn: (await rig.turns()).at(-1), requests: standin.requests.length, log }
          throw new Error(`${error.message}: ${JSON.stringify(state)}`, { cause: error })
        })
        if (!until) {
          assert.equal(turn.outcome, 'success', `"${text}" ended in ${JSON.stringify(turn)}`)
        }
      },
      /** The person's inspector, or what an agent's own call gets. */
      inspect: (reader = { person: true }) => chatContext.read(sessionId, reader),
      change: (change, reader = { person: true }) => chatContext.change(sessionId, change, reader),
      /** What the chat's project has learned, as its people read and change it. */
      knowledge: (entryId) => projectKnowledge.read(sessionId, entryId),
      changeKnowledge: (change) =>
        projectKnowledge.change(sessionId, host.knowledgeChangeSchema.parse(change)),
      /** Another chat on this host, in another workspace of it. */
      async openIn(id, workspaceId, directory) {
        elsewhere.set(workspaceId, directory)
        return openChat(id, workspaceId)
      },
      /** Every byte the host stores for its chats. */
      storedBytes: () =>
        Buffer.concat(
          readdirSync(stateDirectory, { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile())
            .map((entry) => readFileSync(path.join(entry.parentPath, entry.name)))
        ),
      /** Another chat on this host that starts with this one's pinned context, as a fork does. */
      async fork(id) {
        chatContext.carry(sessionId, id)
        return openChat(id)
      },
      /** Compacts as a person's /compact does, on the turn the host opens for it. */
      async compact() {
        messages += 1
        const clientMessageId = `message-${messages}`
        const turn = host.structuredAgentSessionCommandTurn(clientMessageId)
        const { turnId } = turn
        const userItemId = host.agentJournalSubmissionKey(clientMessageId)
        const running = { kind: 'turn', turnId, state: 'running', userItemId }
        rig.journal.appendItem(turn.identity, running, {
          fence: 1,
          turnScope: { kind: 'thread' }
        })
        const outcome = await adapter.compact({
          sessionId,
          fence: 1,
          command: { clientMessageId, ...turn, running }
        })
        assert.equal(outcome.state, 'accepted')
        await eventually('the compaction to end', async () =>
          (await endedTurns()).some((turn) => turn.turnId === turnId)
        )
      },
      /** Every request the stand-in model received, oldest first. */
      requests: () => standin.requests.map(({ body }) => body),
      /** Moves the chat to another folder, which its next start forks the Pi session into. */
      moveTo: (name) => (workspace = folder(name)),
      cancel: () => adapter.cancelTurn({ sessionId, fence: 1 }),
      turns: () => rig.turns(),
      environment,
      project,
      async reply() {
        const texts = (await rig.rows()).flatMap(({ body }) =>
          body.kind === 'message' && body.role === 'assistant'
            ? body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
            : []
        )
        return texts.at(-1)
      },
      /** The arguments of each chat process, oldest first. */
      launches: () =>
        existsSync(launchLog)
          ? readFileSync(launchLog, 'utf8')
              .split('\n')
              .filter((line) => line.includes('--mode rpc') && !line.includes('--no-session'))
          : [],
      /** What the modules reported, without what the host notes of each start itself. */
      storedEvents: () =>
        journalDatabase.db
          .prepare(
            "SELECT turn_id, payload FROM journal_harness_events WHERE module <> 'quirky.harness' ORDER BY rowid"
          )
          .all(),
      commandsIssued: () => journalDatabase.db.prepare('SELECT params FROM proof_commands').all(),
      /** What the host saved of the chat's edits. */
      editVersions: harnessRecords.editVersions,
      /** What deleting the chat does to these records. */
      forget: () => harnessRecords.forget(sessionId),
      commandsWaiting: () => harnessRecords.unconfirmedCommands(sessionId),
      writeAgentFile: (name) => writeFileSync(path.join(agentDir, name), ''),
      writeOwnExtension: (name, source) => writeFileSync(path.join(ownExtensions, name), source),
      readAgentFile: (name) => readFileSync(path.join(agentDir, name), 'utf8'),
      removeAgentFile: (name) => rmSync(path.join(agentDir, name)),
      /** Everything Pi saved of its conversations. */
      savedSessions: () => JSON.stringify(readTree(folder('agent/sessions'))),
      ownFilesUnchanged: () => JSON.stringify(ownFiles()) === JSON.stringify(before),
      async close() {
        installed.dispose()
        for (const opened of chats) {
          await opened.adapter.closeAll().catch(() => {})
          await opened.adapter.drainObservedExits()
        }
        await standin.stop()
        await host.closeProviderTimelineRigs()
        host.closeTestJournalHostDatabases()
        rmSync(root, { recursive: true, force: true, maxRetries: 3 })
      }
    }
  }
  return openWith
    ? openWith({
        host,
        roster,
        agent,
        agentDir,
        environment,
        project,
        workspace: { workspaceId: WORKSPACE_IDS[workspaceKind], workspaceKind },
        stateDirectory,
        store,
        journalDatabase,
        logger,
        log,
        decide,
        requests: () => standin.requests.map(({ body }) => body),
        root,
        async release() {
          installed.dispose()
          await standin.stop()
          host.closeTestJournalHostDatabases()
          rmSync(root, { recursive: true, force: true, maxRetries: 3 })
        }
      })
    : openChat(firstChat)
}
