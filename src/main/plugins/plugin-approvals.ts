import { createHash } from 'node:crypto'
import { pluginAgentId } from '../../shared/plugins/plugin-agent-id'
import type { PluginAgentHarness } from '../../shared/plugins/plugin-agent-manifest'
import { DEFAULT_CARD_MODE } from '../../shared/harness-bridge/card-mode'
import {
  harnessModuleContract,
  PRESENT_CONTRACT
} from '../../shared/harness-bridge/harness-module-contracts'
import type {
  ApprovedAgentExtension,
  ApprovedPluginAgent,
  ApprovedPluginView,
  PluginApprovalDecision,
  PluginApprovalRecord,
  PluginApprovalRow,
  PluginApprovals,
  PluginApprovalState,
  PluginApprovalSubject
} from '../../shared/plugins/plugin-approval'
import { PLUGIN_VIEW_SCHEME } from '../../shared/plugins/plugin-chat-view'
import type { PluginActivationState } from '../../shared/plugins/plugin-consent-state'
import { PI_BOLT_COMPATIBILITY_REPORTS } from '../pi/harness-bridge/pi-bolt-compatibility-reports'
import { resolveLoginShellEnvironment } from '../startup/login-shell-environment'
import { pluginApprovalSubjectKey } from './plugin-approval-settings'
import {
  hasPluginSubjects,
  pluginAgentCommandLine,
  pluginAgentVersionCommandLine,
  readPluginSubjects,
  readPluginViewFile,
  type PluginAgentSubject,
  type PluginExtensionSubject,
  type PluginSubject,
  type PluginViewSubject
} from './plugin-approval-subjects'
import {
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from './plugin-discovery'
import type { PluginServiceOptions } from './plugin-service-options'

/** What approvals read from the service that owns plugins. */
export type PluginApprovalHost = {
  readonly options: Pick<PluginServiceOptions, 'approvalStore' | 'resolveLoginShellEnv'>
  getDiscovered(): readonly DiscoveredPlugin[]
  findValidPlugin(pluginKey: string): ValidDiscoveredPlugin | null
  activationState(plugin: ValidDiscoveredPlugin): PluginActivationState
  onChanged(listener: () => void): () => void
}

const PLAIN_VERSION_FLAGS: ReadonlySet<string> = new Set(['--version', '-v', '-V'])

/** What a person is shown of the version check; nothing for an unchanged plain flag. */
function shownVersionCommand(
  harness: PluginAgentHarness,
  decided: string[] | undefined
): { versionCommandLine?: string[]; previousVersionCommandLine?: string[] } {
  const { args } = harness.version
  const plain = args.length === 1 && PLAIN_VERSION_FLAGS.has(args[0]!)
  const versionCommandLine = pluginAgentVersionCommandLine(harness)
  // A plain check that only follows a renamed program says nothing the command doesn't.
  const previous =
    decided &&
    JSON.stringify(decided) !== JSON.stringify(versionCommandLine) &&
    (!plain || JSON.stringify(decided.slice(1)) !== JSON.stringify(args))
      ? decided
      : undefined
  return {
    ...(plain && !previous ? {} : { versionCommandLine }),
    ...(previous ? { previousVersionCommandLine: previous } : {})
  }
}

const grantKey = (plugin: ValidDiscoveredPlugin) => plugin.grantKey ?? plugin.pluginKey

function approvalSubject(subject: PluginSubject): PluginApprovalSubject {
  return {
    kind: subject.kind,
    id: subject.kind === 'view' ? subject.view.id : subject.harness.id
  }
}

function viewKeyOf({ plugin, view }: PluginViewSubject): string {
  return `${grantKey(plugin)}/${view.id}`
}

function viewUrl(contentHash: string, path: string): string {
  return `${PLUGIN_VIEW_SCHEME}://${contentHash}/${path.split('/').map(encodeURIComponent).join('/')}`
}

function approvalState(
  record: PluginApprovalRecord | undefined,
  fingerprint: string | null
): PluginApprovalState {
  if (!record) {
    return 'pending'
  }
  return fingerprint !== null && record.fingerprint !== fingerprint ? 'changed' : record.decision
}

const showsCards = ({ extension }: PluginExtensionSubject): boolean =>
  extension.modules.includes(PRESENT_CONTRACT.id)

function extensionRow(
  subject: PluginExtensionSubject,
  record: PluginApprovalRecord | undefined
): Pick<PluginApprovalRow, 'title' | 'problem' | 'extension'> {
  const { harness, extension, fingerprint } = subject
  const on = record?.decision === 'approved' ? (record.modules ?? []) : []
  const platform = `${process.platform}-${process.arch}`
  return {
    title: harness.title,
    ...(fingerprint === null ? { problem: 'files-missing' } : {}),
    extension: {
      modules: extension.modules.map((id) => {
        const contract = harnessModuleContract(id)
        // A module this Quirky doesn't know can't claim to be harmless.
        return {
          id,
          name: contract?.name ?? id,
          access: contract?.access ?? 'write',
          on: on.includes(id)
        }
      }),
      allowUntested: record?.decision === 'approved' && record.allowUntested === true,
      testedVersions: PI_BOLT_COMPATIBILITY_REPORTS.filter(
        (report) => report.platform === platform
      ).map((report) => report.piBoltVersion),
      ...(showsCards(subject) ? { cards: record?.cards ?? DEFAULT_CARD_MODE } : {})
    }
  }
}

/** A subject as last read, with its plugin as it stands now; `unread` once that plugin has been
 *  read again and these files haven't. */
type CachedSubject = { subject: PluginSubject; plugin: ValidDiscoveredPlugin; unread: boolean }

/** Files are read ahead and cached; decisions, enablement and removal are applied on every read, so
 *  a synchronous caller never sees a revoked approval. */
class HostPluginApprovals implements PluginApprovals {
  private subjects: PluginSubject[] = []
  private readonly listeners = new Set<() => void>()
  private queued: Promise<void> | null = null
  private tail: Promise<void> = Promise.resolve()
  private published = JSON.stringify([[], []])

  constructor(private readonly host: PluginApprovalHost) {
    host.onChanged(() => {
      void this.refresh().catch((error) =>
        console.warn('[plugins] failed to read approval subjects:', error)
      )
    })
  }

  onChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async rows(): Promise<PluginApprovalRow[]> {
    await this.refresh()
    return this.current().map((subject) => this.row(subject))
  }

  async decide(decision: PluginApprovalDecision): Promise<PluginApprovalRow> {
    await this.refresh()
    const subject = this.current().find((entry) => {
      const { kind, id } = approvalSubject(entry)
      return (
        entry.plugin.pluginKey === decision.pluginKey &&
        kind === decision.subject.kind &&
        id === decision.subject.id
      )
    })
    const store = this.host.options.approvalStore
    if (!subject || subject.fingerprint === null || !store) {
      throw new Error('plugin_approval_unavailable')
    }
    if (subject.fingerprint !== decision.reviewedFingerprint) {
      throw new Error('plugin_approval_stale')
    }
    const modules = decision.modules ?? []
    if (
      subject.kind === 'extension'
        ? modules.some((id) => !subject.extension.modules.includes(id)) ||
          (decision.cards !== undefined && !showsCards(subject))
        : modules.length > 0 || decision.allowUntested || decision.cards !== undefined
    ) {
      throw new Error('plugin_approval_unavailable')
    }
    const approvals = store.read()
    const key = grantKey(subject.plugin)
    const cards = decision.cards ?? this.record(subject)?.cards
    store.write({
      ...approvals,
      [key]: {
        ...approvals[key],
        [pluginApprovalSubjectKey(decision.subject)]: {
          decision: decision.decision === 'approve' ? 'approved' : 'declined',
          fingerprint: subject.fingerprint,
          ...(subject.kind === 'agent'
            ? {
                commandLine: pluginAgentCommandLine(subject.harness),
                versionCommandLine: pluginAgentVersionCommandLine(subject.harness)
              }
            : {}),
          ...(subject.kind === 'extension' && decision.decision === 'approve'
            ? { modules, allowUntested: decision.allowUntested === true }
            : {}),
          ...(cards ? { cards } : {})
        }
      }
    })
    this.publish()
    return this.row(subject)
  }

  approvedAgents(): ApprovedPluginAgent[] {
    return this.cached().flatMap(({ subject, plugin, unread }) => {
      if (subject.kind !== 'agent') {
        return []
      }
      const { harness, resolvedPath, fingerprint, iconDataUrl } = subject
      const record = this.approvedRecord(subject, plugin)
      if (!record) {
        return []
      }
      // An unread agent stays listed, because leaving the list stops its chats; nothing starts on it.
      const problem = unread
        ? ('changed' as const)
        : fingerprint === null
          ? ('program-missing' as const)
          : fingerprint === record.fingerprint
            ? undefined
            : ('changed' as const)
      const extension = this.approvedExtension(subject)
      return [
        {
          agent: pluginAgentId(plugin.pluginKey, harness.id),
          pluginKey: plugin.pluginKey,
          pluginName: plugin.manifest.name,
          harness,
          rootDir: plugin.rootDir,
          fingerprint: record.fingerprint,
          resolvedPath,
          ...(iconDataUrl ? { iconDataUrl } : {}),
          ...(problem ? { problem } : {}),
          ...(extension ? { extension } : {})
        }
      ]
    })
  }

  /** The agent's extension while its own approval stands and turns at least one module on. */
  private approvedExtension(agent: PluginAgentSubject): ApprovedAgentExtension | null {
    const cached = this.cached().find(
      (entry): entry is CachedSubject & { subject: PluginExtensionSubject } =>
        entry.subject.kind === 'extension' &&
        entry.subject.harness.id === agent.harness.id &&
        entry.subject.plugin.pluginKey === agent.plugin.pluginKey
    )
    const record = cached ? this.approvedRecord(cached.subject, cached.plugin) : null
    if (!cached || !record?.modules?.length) {
      return null
    }
    const { subject, unread } = cached
    const changed = unread || subject.sha256 === null || subject.fingerprint !== record.fingerprint
    return {
      entry: subject.extension.entry,
      sha256: subject.sha256 ?? '',
      modules: record.modules,
      allowUntested: record.allowUntested === true,
      ...(record.cards ? { cards: record.cards } : {}),
      ...(changed ? { changed: true as const } : {})
    }
  }

  approvedView(viewKey: string): ApprovedPluginView | null {
    const subject = this.current().find(
      (entry): entry is PluginViewSubject => entry.kind === 'view' && viewKeyOf(entry) === viewKey
    )
    if (!subject || this.approvedRecord(subject)?.fingerprint !== subject.fingerprint) {
      return null
    }
    const { plugin, view, fingerprint, contentHash, requires } = subject
    return fingerprint === null
      ? null
      : {
          viewKey,
          pluginKey: plugin.pluginKey,
          title: view.title,
          fingerprint,
          contentHash,
          entryUrl: viewUrl(contentHash, view.entry),
          ...(view.style ? { styleUrl: viewUrl(contentHash, view.style) } : {}),
          requires,
          // Clients get agent ids, unlike a row's harness ids: they never compute one.
          defaultFor: view.defaultFor.map((id) => pluginAgentId(plugin.pluginKey, id))
        }
  }

  /** An approved view's entry or style by the content hash in its address, hashed again on this
   *  read; null for anything else. */
  async readViewFile(contentHash: string, path: string): Promise<Buffer | null> {
    const serves = (subject: PluginViewSubject): boolean =>
      subject.contentHash === contentHash && this.approvedView(viewKeyOf(subject)) !== null
    for (const subject of this.current()) {
      if (subject.kind !== 'view' || !serves(subject)) {
        continue
      }
      const expected = subject.files.find(([file]) => file === path)?.[1]
      if (!expected) {
        continue
      }
      const content = await readPluginViewFile(subject.plugin.rootDir, path)
      const actual = createHash('sha256').update(content).digest('hex')
      // Approval can be withdrawn while the file is being read.
      return actual === expected && this.approvedView(viewKeyOf(subject)) !== null ? content : null
    }
    return null
  }

  private refresh(): Promise<void> {
    this.queued ??= this.tail.then(() => {
      this.queued = null
      return this.readSubjects()
    })
    this.tail = this.queued.catch(() => undefined)
    return this.queued
  }

  private async readSubjects(): Promise<void> {
    const resolveEnv =
      this.host.options.resolveLoginShellEnv ??
      (() => resolveLoginShellEnvironment({ keepCaptured: true }))
    let env: Promise<NodeJS.ProcessEnv> | undefined
    const plugins = this.host
      .getDiscovered()
      .filter(
        (plugin): plugin is ValidDiscoveredPlugin =>
          !isInvalidDiscoveredPlugin(plugin) &&
          hasPluginSubjects(plugin) &&
          this.host.activationState(plugin) !== 'disabled'
      )
    const subjects = await Promise.all(
      plugins.map((plugin) => readPluginSubjects(plugin, () => (env ??= resolveEnv())))
    )
    this.subjects = subjects.flat()
    this.publish()
  }

  /** Cached subjects whose plugin is still there and not disabled. */
  private cached(): CachedSubject[] {
    return this.subjects.flatMap((subject) => {
      const { pluginKey, rootDir, consentFingerprint } = subject.plugin
      const plugin = this.host.findValidPlugin(pluginKey)
      if (!plugin || this.host.activationState(plugin) === 'disabled') {
        return []
      }
      const unread = plugin.rootDir !== rootDir || plugin.consentFingerprint !== consentFingerprint
      return [{ subject, plugin, unread }]
    })
  }

  /** Cached subjects read from the plugin as it stands. */
  private current(): PluginSubject[] {
    return this.cached().flatMap(({ subject, unread }) => (unread ? [] : [subject]))
  }

  private record(
    subject: PluginSubject,
    plugin = subject.plugin
  ): PluginApprovalRecord | undefined {
    const approvals = this.host.options.approvalStore?.read()
    return approvals?.[grantKey(plugin)]?.[pluginApprovalSubjectKey(approvalSubject(subject))]
  }

  /** The stored approval, only while the plugin's base consent also stands. */
  private approvedRecord(
    subject: PluginSubject,
    plugin = subject.plugin
  ): PluginApprovalRecord | null {
    const record = this.record(subject, plugin)
    return record?.decision === 'approved' && this.host.activationState(plugin) === 'approved'
      ? record
      : null
  }

  private row(subject: PluginSubject): PluginApprovalRow {
    const { plugin, fingerprint } = subject
    const record = this.record(subject)
    const state = approvalState(record, fingerprint)
    const base = {
      pluginKey: plugin.pluginKey,
      pluginName: plugin.manifest.name,
      pluginVersion: plugin.manifest.version,
      subject: approvalSubject(subject),
      state,
      fingerprint
    }
    if (subject.kind === 'view') {
      const { view, problem } = subject
      return {
        ...base,
        title: view.title,
        ...(problem ? { problem } : {}),
        view: {
          linked: plugin.isDev,
          defaultFor: [...view.defaultFor],
          ...(problem === 'contract-unsupported'
            ? { requiresKit: plugin.manifest.requires?.chatView }
            : {})
        }
      }
    }
    if (subject.kind === 'extension') {
      return { ...base, ...extensionRow(subject, record) }
    }
    const { harness, resolvedPath, sharedFolder } = subject
    const commandLine = pluginAgentCommandLine(harness)
    const previous = state === 'changed' ? record?.commandLine : undefined
    return {
      ...base,
      title: harness.title,
      ...(fingerprint === null ? { problem: 'program-missing' } : {}),
      agent: {
        driver: harness.driver,
        commandLine,
        resolvedPath,
        ...(previous && JSON.stringify(previous) !== JSON.stringify(commandLine)
          ? { previousCommandLine: previous }
          : {}),
        ...shownVersionCommand(
          harness,
          state === 'changed' ? record?.versionCommandLine : undefined
        ),
        fullAccess: harness.driver !== 'acp',
        ...(harness.install ? { install: harness.install } : {}),
        ...(sharedFolder ? { sharedFolder } : {})
      }
    }
  }

  private publish(): void {
    const views = this.current().flatMap((subject) =>
      subject.kind === 'view' ? (this.approvedView(viewKeyOf(subject)) ?? []) : []
    )
    const next = JSON.stringify([this.approvedAgents(), views])
    if (next !== this.published) {
      this.published = next
      for (const listener of this.listeners) {
        listener()
      }
    }
  }
}

export type PluginViewFileReader = (contentHash: string, path: string) => Promise<Buffer | null>

/** Approvals for the host's plugins. `onChanged` fires when what is approved, or its state on disk,
 *  changes; before the first read of the files nothing is listed as approved. */
export function createPluginApprovals(
  host: PluginApprovalHost
): PluginApprovals & { readViewFile: PluginViewFileReader } {
  return new HostPluginApprovals(host)
}
