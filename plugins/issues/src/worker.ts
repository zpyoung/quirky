import { agentOptions } from './agent-start-options'
import { pendingAgentStarts, uncertainStartRequest } from './agent-start-records'
import { releaseAgentStart, startAgent } from './agent-starts'
import { withLiveMarkers, withRowMarkers } from './live-markers'
import { recordConsult } from './consult-decisions'
import { inspectHolds, resolveHold } from './import-holds'
import { observePullRequests } from './pr-observations'
import { panelAction, panelProjects, panelBadge } from './panel'
import { inbox, notices } from './panel-inbox'
import { avatarActionResult, avatarExport } from './avatar-exports'
import { runTool } from './tools'
import { automationJob } from './workflows/workflow-job'
import { workflowOptions } from './workflows/workflow-options'
import { workflowProviders } from './workflows/workflow-providers'
import { IssueTargetSchema } from './issues-params'
import { z } from 'zod'
import { join } from 'node:path'
import { ruleCommands } from './workflows/workflow-command-definitions'
import { runCommands } from './workflows/workflow-command-runs'
import { IssueWorkflowEngine } from './workflows/workflow-engine'
import { pendingStarts, runWorkCommand } from './work-intents'
import { withPairedWorktreeIds, withRecordedWorktreeIds } from './paired-worktree-ids'
import { installExchange, readExchange } from './issue-exchange'
import { proposeChange, review } from './issue-approvals'
import { definePlugin, type Context } from '@quirky/plugin-sdk'
import { toolActor } from './tool-actor'
import type { IssueActor } from './issue-types'
import { IssueStore } from './issue-store'
import { IssuesService } from './issues-service'
import { IssuesError } from './issues-error'
import * as params from './issues-params'
import { openStore } from './profile.mjs'
import type { ProjectCatalog } from './projects'

const workflowCommands = [...ruleCommands, ...runCommands]
type Action = (service: IssuesService, input: unknown, actor: IssueActor) => Promise<unknown>
const actions: Record<string, Action> = {
  list: (service, input) => service.list(params.IssueListQuerySchema.parse(input)),
  show: (service, input) => service.get(params.IssueRefSchema.parse(input)),
  create: (service, input, actor) =>
    service.create(params.IssueCreateInputSchema.parse(input), actor),
  update: (service, input, actor) =>
    service.update(params.IssueUpdateInputSchema.parse(input), actor),
  comment: (service, input, actor) =>
    service.comment(params.IssueCommentInputSchema.parse(input), actor),
  relate: (service, input, actor) =>
    service.relate(params.IssueRelateInputSchema.parse(input), actor),
  link: (service, input, actor) => service.link(params.IssueLinkInputSchema.parse(input), actor),
  claim: (service, input, actor) => service.claim(params.IssueClaimInputSchema.parse(input), actor),
  triage: (service, input) => service.triage(params.IssueTriageQuerySchema.parse(input)),
  seen: (service, input) => service.markTriageSeen(params.IssueTriageSeenInputSchema.parse(input)),
  undo: (service, input, actor) => service.undo(params.IssueUndoInputSchema.parse(input), actor),
  summary: (service, input) => service.summary(params.IssueSummaryQuerySchema.parse(input)),
  settings: (service, input) =>
    service.getSettings(params.IssueSettingsGetInputSchema.parse(input).projectKey),
  configure: (service, input, actor) =>
    service.setSettings(params.IssueSettingsInputSchema.parse(input), actor),
  labels: (service, input) => service.listLabels(params.IssueLabelListInputSchema.parse(input)),
  'label.set': (service, input) => service.setLabel(params.IssueLabelSetInputSchema.parse(input)),
  views: (service, input) => service.listViews(params.IssueViewListInputSchema.parse(input)),
  'view.save': (service, input) => service.saveView(params.IssueViewSaveInputSchema.parse(input)),
  'view.delete': (service, input) =>
    service.deleteView(params.IssueViewDeleteInputSchema.parse(input)),
  decisions: (service, input) => service.listDecisions(params.DecisionListInputSchema.parse(input)),
  'decision.show': (service, input) =>
    service.getDecision(params.DecisionGetInputSchema.parse(input)),
  'decision.create': (service, input, actor) =>
    service.createDecision(params.DecisionCreateInputSchema.parse(input), actor),
  'decision.update': (service, input, actor) =>
    service.updateDecision(params.DecisionUpdateInputSchema.parse(input), actor)
}

let disposed = false

/** Reviews checks or releases an agent start through the calls it uses for work requests. */
function agentStartInput(store: IssueStore, id: string, input: unknown) {
  if (id === 'agent.start') {
    return z.record(z.string(), z.unknown()).parse(input)
  }
  if (id !== 'start.approve' && id !== 'start.cancel') {
    return null
  }
  const { projectKey, digest } = z
    .looseObject({ projectKey: z.string(), digest: z.string() })
    .parse(input)
  return uncertainStartRequest(store.connection(), projectKey, digest)
}

const starts = ['start.plan', 'start.approve', 'start.cancel', 'pipeline.list']
const reads = ['lookup', 'search', 'changes', 'capture', 'record']
const requests = ['propose', 'outcome', 'link', 'reserve', 'commit', 'release']
const reviews = ['approval.list', 'approval.decide']
async function invoke(context: Context, id: string, asked: unknown, tool = false) {
  if (id === 'automation.tick') {
    return automationJob(context, asked, () => disposed)
  }
  const method = id.startsWith('export.') ? id.slice('export.'.length) : null
  const caller = context.invocation
  if (
    !caller ||
    (method
      ? caller.kind !== 'plugin' || caller.projectKeys.length !== 1 || !caller.authority
      : !['desktop', 'local-cli'].includes(caller.kind) &&
        !(
          tool &&
          (caller.kind === 'paired-device' || caller.kind === 'avatar' || caller.kind === 'bot')
        )) ||
    !caller.projectKeys.length ||
    disposed
  ) {
    throw new Error('scope_denied')
  }
  const reviewed = caller.kind === 'avatar' || caller.kind === 'bot'
  const identity = await context.projects.catalog()
  const approved = new Set(identity.approved.filter((key) => caller.projectKeys.includes(key)))
  if (
    !approved.size ||
    (id === 'workflow.settings' &&
      (caller.kind !== 'desktop' || identity.approved.some((key) => !approved.has(key))))
  ) {
    throw new Error('scope_denied')
  }
  const catalog: ProjectCatalog = {
    ...identity,
    detached: identity.detached.filter((key) => approved.has(key))
  }
  const { path, generation } = await context.profile.directory()
  if (!generation || disposed) {
    throw new Error('stale_generation')
  }
  const store = new IssueStore(
    openStore(path),
    () => {
      if (disposed) {
        throw new Error('stale_generation')
      }
    },
    caller.kind === 'desktop' ? new Set(identity.approved) : undefined
  )
  try {
    installExchange(store.connection())
    const input =
      caller.kind === 'paired-device'
        ? withRecordedWorktreeIds(store.connection(), [...approved], asked)
        : asked
    if (method) {
      const key = caller.projectKeys[0]
      if (!key || !approved.has(key) || !caller.authority) {
        throw new Error('scope_denied')
      }
      const value = reads.includes(method)
        ? readExchange(store.connection(), key, method, input)
        : proposeChange(store, key, caller.subject, caller.authority, method, input)
      // Every provider of a `captures` route answers with the record itself.
      return method === 'capture' || method === 'record' ? value : { ok: true, value }
    }
    if (id === 'recovery.list' || id === 'recovery.resolve') {
      const key = caller.projectKeys[0]
      if (
        !tool ||
        caller.kind !== 'desktop' ||
        caller.projectKeys.length !== 1 ||
        !approved.has(key)
      ) {
        throw new Error('scope_denied')
      }
      return {
        ok: true,
        value:
          id === 'recovery.list'
            ? inspectHolds(store, key, input)
            : resolveHold(store, key, caller.subject, input)
      }
    }
    if (id === 'inbox' || id === 'notices' || id === 'start.pending') {
      const key = caller.projectKeys[0]
      if (caller.projectKeys.length !== 1 || !approved.has(key)) {
        throw new Error('scope_denied')
      }
      if (id === 'start.pending') {
        if (caller.kind !== 'desktop') {
          throw new Error('scope_denied')
        }
        const pending = pendingStarts(store, key, caller.subject, input)
        const { after } = z.object({ after: z.number().default(0) }).parse(input)
        const agents = after ? [] : pendingAgentStarts(store.connection(), key)
        return { ok: true, value: { ...pending, records: [...agents, ...pending.records] } }
      }
      if (id === 'notices') {
        return { ok: true, value: notices(store.connection(), key, input) }
      }
      const page = inbox(store.connection(), key, input)
      return {
        ok: true,
        value: { ...page, items: await withRowMarkers(store.connection(), context, page.items) }
      }
    }
    const agentStart = agentStartInput(store, id, input)
    if (id === 'agent.options' || id === 'workflow.options' || agentStart) {
      const key = caller.projectKeys[0]
      if (!tool || caller.kind !== 'desktop' || caller.projectKeys.length !== 1 || !key) {
        throw new Error('scope_denied')
      }
      if (!approved.has(key)) {
        throw new Error('scope_denied')
      }
      if (agentStart) {
        const { projectKey } = z.object({ projectKey: z.literal(key) }).parse(agentStart)
        const value =
          id === 'start.cancel'
            ? releaseAgentStart(store, agentStart)
            : await startAgent(store, context, catalog, { ...agentStart, projectKey })
        return { ok: true, value }
      }
    }
    if (starts.includes(id) || (tool && id === 'start.options')) {
      return { ok: true, value: await runWorkCommand(store, context, catalog, approved, id, input) }
    }
    if (reviews.includes(id)) {
      return { ok: true, value: await review(store, context, approved, catalog, id, input) }
    }
    const service = new IssuesService({
      db: store,
      catalog: () => catalog,
      approved: () => approved
    })
    if (id === 'similar') {
      const candidate = params.IssueCreateInputSchema.pick({
        target: true,
        title: true,
        location: true
      }).parse(input)
      return { ok: true, value: await service.similar(candidate) }
    }
    if (id === 'agent.options') {
      const value = await agentOptions(context, service, catalog, caller.projectKeys[0], input)
      return { ok: true, value }
    }
    if (id === 'workflow.options') {
      const [key] = caller.projectKeys
      return { ok: true, value: await workflowOptions(store, context, catalog, key, input) }
    }
    const actor = toolActor(caller)
    const workflow = workflowCommands.find((command) => command.id === id)
    if (workflow) {
      const { target } = z.object({ target: IssueTargetSchema.optional() }).parse(input)
      const key = target && !target.group ? await service.resolveProjectKey(target) : undefined
      const needsProviders = id !== 'workflow.runs.list' && id !== 'workflow.runs.get'
      const provider =
        key && needsProviders ? await workflowProviders(store, context, key, catalog) : undefined
      const engine = new IssueWorkflowEngine({
        store,
        service,
        interactiveOnly: true,
        log: () => {},
        ...(provider ? { validationContext: () => provider.validation } : {})
      })
      if (provider) {
        engine.bindPorts(provider.ports)
      }
      const files = engine.createFileStore(() => join(path, 'workflows'))
      try {
        const value = await workflow.run({ engine, service, caller, actor }, input)
        return { ok: true, value: value ?? null }
      } finally {
        await files.whenIdle()
        await engine.settle()
        engine.dispose()
      }
    }
    if (id === 'show') {
      const detail = await service.get(params.IssueRefSchema.parse(input))
      const [issue] = await withLiveMarkers(store.connection(), context, [detail.issue])
      return { ok: true, value: { ...detail, issue } }
    }
    if (id === 'list') {
      const list = await service.list(params.IssueListQuerySchema.parse(input))
      const issues = await withLiveMarkers(store.connection(), context, list.issues)
      return { ok: true, value: { ...list, issues } }
    }
    const result = await actions[id](service, input, actor)
    return {
      ok: true,
      value: reviewed ? avatarActionResult(result) : (result ?? null)
    }
  } catch (error) {
    if (error instanceof IssuesError) {
      return {
        ok: false,
        code: error.code,
        message: error.message,
        details: reviewed ? null : (error.details ?? null)
      }
    }
    throw error
  } finally {
    store.close()
  }
}

/** Runs what a panel or a tool asks. */
async function invokeAsTool(context: Context, id: string, input: unknown) {
  const answer = await invoke(context, id, input, true)
  return context.invocation?.kind === 'paired-device' ? withPairedWorktreeIds(answer) : answer
}

export default definePlugin({
  prepare(registry) {
    registry.on(
      'pullRequest.observed',
      observePullRequests(() => disposed)
    )
    for (const method of ['recent', 'inspect'] as const) {
      registry.command(`avatar.${method}`, (context, input) =>
        avatarExport(context, method, input, () => disposed)
      )
    }
    registry.command('consult.decision', (context, input) =>
      recordConsult(context, input, () => disposed)
    )
    registry.command('open', () => ({ panelId: 'tracker' }))
    registry.command('panel.projects', panelProjects)
    registry.command('panel.badge', panelBadge)
    registry.command('panel.action', (context, input) =>
      panelAction(context, input, (id, args) => invokeAsTool(context, id, args))
    )
    registry.command('tools', async (context, input) =>
      runTool(context.invocation, input, (id, args) => invokeAsTool(context, id, args))
    )
    for (const id of [
      'automation.tick',
      ...Object.keys(actions),
      ...workflowCommands.map((command) => command.id),
      ...reviews,
      ...starts,
      ...[...reads, ...requests].map((name) => `export.${name}`)
    ]) {
      registry.command(id, (context, input) => invoke(context, id, input))
    }
  },
  dispose() {
    disposed = true
  }
})
