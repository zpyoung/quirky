import { definePlugin, type Context } from '@quirky/plugin-sdk'
import type { IssueActor } from './issue-types'
import { IssueStore } from './issue-store'
import { IssuesService } from './issues-service'
import { IssuesError } from './issues-error'
import * as params from './issues-params'
import { openStore } from './profile.mjs'
import type { ProjectCatalog } from './projects'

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

async function invoke(context: Context, action: Action, input: unknown) {
  const caller = context.invocation
  if (
    !caller ||
    !['desktop', 'local-cli'].includes(caller.kind) ||
    !caller.projectKeys.length ||
    disposed
  ) {
    throw new Error('scope_denied')
  }
  const identity = await context.projects.catalog()
  const approved = new Set(identity.approved.filter((key) => caller.projectKeys.includes(key)))
  if (!approved.size) {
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
  const store = new IssueStore(openStore(path), () => {
    if (disposed) {
      throw new Error('stale_generation')
    }
  })
  try {
    const service = new IssuesService({
      db: store,
      catalog: () => catalog,
      approved: () => approved
    })
    const actor: IssueActor =
      caller.kind === 'desktop' ? { kind: 'human' } : { kind: 'unknown-agent' }
    const result = await action(service, input, actor)
    return { ok: true, value: result ?? null }
  } catch (error) {
    if (error instanceof IssuesError) {
      return { ok: false, code: error.code, message: error.message, details: error.details }
    }
    throw error
  } finally {
    store.close()
  }
}

export default definePlugin({
  prepare(registry) {
    for (const [id, action] of Object.entries(actions)) {
      registry.command(id, (context, input) => invoke(context, action, input))
    }
  },
  dispose() {
    disposed = true
  }
})
