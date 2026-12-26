import { definePlugin, type Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { advanceConsultations, isOpen } from './consultation/consultation-flow'
import { openDelegated } from './consultation/owner-answer'
import { createConsultationClient } from './consultation/workstreams-consultations'
import { OWNERSHIP_LOOKUP_VERSION } from './contracts/ownership-lookup-v1'
import { storedReview } from './coordination/change-summary'
import { OwnershipRefusal, type ReviewScope } from './coordination/review-scope'
import {
  administer,
  administration,
  closeChange,
  mapDigest
} from './coordination/ownership-administration'
import { answerLookup } from './coordination/ownership-lookup-provider'
import { currentGuidance, isCurrent } from './coordination/requirement-coverage'
import { OWNERSHIP_INSTRUCTIONS, OWNERSHIP_TOOLS, OwnershipHeld } from './ownership-tools'
import { consultationCost, pilotReport } from './pilot/pilot-report'
import { resolveWorkspace } from './repository/workspace-members'
import { OwnershipDb } from './store/ownership-db'
import { projectLedger, type ProjectLedger } from './store/project-ledger'

const JOB_INTERVAL_MS = 60_000
const SHOWN_CHANGES = 40
const SHOWN_AUTHORIZATIONS = 20

const projectInput = z.strictObject({ projectKey: z.string().min(1) })
const actionInput = z.strictObject({
  projectKey: z.string().min(1),
  change: z.union([administration, z.strictObject({ action: z.literal('project.delete') })])
})
const toolInput = z.discriminatedUnion('method', [
  z.object({ method: z.literal('list'), projectKey: z.string().min(1) }),
  z.object({
    method: z.literal('call'),
    projectKey: z.string().min(1),
    name: z.string(),
    input: z.record(z.string(), z.unknown())
  })
])
const jobInput = z.object({ lease: z.object({ jobId: z.string(), token: z.string() }) })

let disposed = false

function checkFence(): void {
  if (disposed) {
    throw new Error('stale_generation')
  }
}

async function withStore<T>(
  context: Context,
  work: (db: OwnershipDb) => T | Promise<T>
): Promise<T> {
  checkFence()
  const { path, generation } = await context.profile.directory()
  checkFence()
  if (!generation) {
    throw new Error('stale_generation')
  }
  const db = new OwnershipDb(path, checkFence)
  try {
    return await work(db)
  } finally {
    db.close()
  }
}

async function readCatalog(context: Context) {
  const caller = context.invocation
  if (!caller) {
    throw new Error('scope_denied')
  }
  const catalog = await context.projects.catalog()
  return {
    catalog,
    allowed: catalog.approved.filter((key) => caller.projectKeys.includes(key))
  }
}

async function withProject<T>(
  context: Context,
  projectKey: string,
  work: (scope: ReviewScope, db: OwnershipDb) => T | Promise<T>
): Promise<T> {
  const { catalog, allowed } = await readCatalog(context)
  if (!allowed.includes(projectKey)) {
    throw new Error('scope_denied')
  }
  return withStore(context, (db) => work(reviewScope(context, db, catalog, projectKey), db))
}

function reviewScope(
  context: Context,
  db: OwnershipDb,
  catalog: ReviewScope['catalog'],
  projectKey: string
): ReviewScope {
  const { source, kind, subject } = context.invocation ?? {}
  return {
    ledger: projectLedger(db, projectKey),
    context,
    catalog,
    caller: {
      // A chat's subject only names it to this plugin, so it says nothing to a person.
      subject: source?.agent ?? (kind === 'avatar' ? 'chat' : (subject ?? 'unknown')),
      session: source?.session ?? null,
      workspaceId: source?.workspace ?? null
    },
    ports: {
      client: createConsultationClient(context.requests, projectKey),
      sessions: context.sessions,
      now: Date.now
    }
  }
}

/** A refusal is an answer, so callers get its code instead of a crash. */
async function answerTool(work: () => Promise<unknown>) {
  try {
    return { ok: true, value: await work() }
  } catch (error) {
    if (error instanceof OwnershipHeld) {
      return { ok: false, code: error.code, message: error.message, details: error.review }
    }
    if (error instanceof OwnershipRefusal) {
      return { ok: false, code: error.code, message: error.message }
    }
    if (error instanceof z.ZodError) {
      return { ok: false, code: 'invalid_input', message: z.prettifyError(error) }
    }
    throw error
  }
}

function dispatchTool(context: Context, rawInput: unknown) {
  const request = toolInput.parse(rawInput)
  return withProject(context, request.projectKey, async (scope) => {
    if (request.method === 'list') {
      return {
        skill: { name: 'quirky-ownership', instructions: OWNERSHIP_INSTRUCTIONS },
        tools: OWNERSHIP_TOOLS.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema
        }))
      }
    }
    const found = OWNERSHIP_TOOLS.find(({ name }) => name === request.name)
    return found
      ? answerTool(() => found.call(scope, request.input))
      : { ok: false, code: 'unknown_tool', message: `Unknown tool: ${request.name}` }
  })
}

async function listProjects(context: Context) {
  const { catalog, allowed } = await readCatalog(context)
  const labels = new Map([
    ...catalog.projects.map(({ id, displayName }): [string, string] => [
      `project:${id}`,
      displayName
    ]),
    ...catalog.folders.map(({ id, name }): [string, string] => [`folder:${id}`, name])
  ])
  return {
    projects: allowed.map((key) => ({ key, label: labels.get(key) ?? key })),
    canManage: context.invocation?.kind === 'desktop'
  }
}

async function readAgents(context: Context, projectKey: string) {
  try {
    return (await context.sessions.agents({ projectKey })).agents.map(({ id, label }) => ({
      id,
      label
    }))
  } catch {
    return []
  }
}

function mapSummary(ledger: ProjectLedger) {
  return ledger.maps.list().map((entry) => ({
    state: entry.state,
    memberKey: entry.memberKey,
    digest: mapDigest(entry),
    id: entry.map.id,
    revision: entry.map.revision,
    sourceRevision: entry.map.sourceRevision,
    integrationRef: entry.integrationRef,
    path: entry.path,
    actor: entry.actor,
    at: entry.at,
    domains: entry.domains,
    mechanisms: entry.map.mechanisms.map(({ id, domain, behavior, authority, exceptions }) => ({
      id,
      domain,
      behavior,
      modules: authority.modules.map(({ path }) => path),
      exceptions: exceptions.map(({ id: exception, approvedBy, rationale, paths }) => ({
        id: exception,
        approvedBy,
        rationale,
        paths
      }))
    }))
  }))
}

function readPanel(context: Context, rawInput: unknown) {
  const { projectKey } = projectInput.parse(rawInput)
  return withProject(context, projectKey, async ({ ledger, catalog }) => {
    const settings = ledger.settings()
    const changes = ledger.changes.list()
    const consultations = ledger.consultations.list()
    const [cost, agents] = await Promise.all([
      consultationCost(context.agentUsage, projectKey, consultations),
      readAgents(context, projectKey)
    ])
    checkFence()
    const guidance = new Map(
      settings.domains.map(({ id, memberKey }) => [
        id,
        currentGuidance(ledger.adoptedMap(memberKey)?.map ?? null)
      ])
    )
    return {
      settings,
      agents,
      maps: mapSummary(ledger),
      rules: ledger.rules.list().map((rule) => ({
        ...rule,
        stale:
          rule.state === 'active' && !isCurrent(rule.basis, guidance.get(rule.domain) ?? new Map())
      })),
      changeCount: changes.length,
      changes: changes
        .toSorted((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, SHOWN_CHANGES)
        .map((change) => {
          const review = storedReview(ledger, catalog, change)
          return {
            id: change.id,
            title: change.title,
            status: change.status,
            phase: change.phase,
            workspaceId: change.workspaceId,
            lead: change.lead.subject,
            updatedAt: change.updatedAt,
            checked: change.checks.count > 0,
            unverified: change.unverified,
            head: change.candidate?.head ?? null,
            assessment: change.assessment,
            exceptions: change.exceptions.map(({ domain, actor, reason, paths, at }) => ({
              domain,
              actor,
              reason,
              at,
              paths: paths.length
            })),
            authorizations: change.authorizations.slice(-SHOWN_AUTHORIZATIONS),
            held: review?.held ?? false,
            domains:
              review?.domains.map(({ requirement, ...rest }) => ({
                ...rest,
                basis: requirement.basis,
                mechanisms: [
                  ...new Set(requirement.items.flatMap(({ mechanism }) => mechanism ?? []))
                ],
                classes: [...new Set(requirement.items.map((item) => item.class))],
                pathCount: new Set(requirement.items.flatMap(({ paths }) => paths)).size
              })) ?? []
          }
        }),
      report: pilotReport(changes, consultations, cost)
    }
  })
}

function runAction(context: Context, rawInput: unknown) {
  if (context.invocation?.kind !== 'desktop') {
    throw new Error('scope_denied')
  }
  const parsed = actionInput.safeParse(rawInput)
  if (!parsed.success) {
    return { ok: false, code: 'invalid_input', message: z.prettifyError(parsed.error) }
  }
  const { projectKey, change } = parsed.data
  return withProject(context, projectKey, async ({ ledger, ports }, db) =>
    answerTool(async () => {
      if (change.action === 'project.delete') {
        for (const entry of ledger.consultations.list().filter(isOpen)) {
          ledger.moveConsultation(entry, { state: 'withdrawing' })
        }
        await advanceConsultations(ledger, ports)
        db.deleteProject(projectKey)
        return null
      }
      administer(ledger, change, context.invocation?.subject ?? 'owner', Date.now())
      if (change.action === 'change.close' || change.action === 'consultation.set') {
        await advanceConsultations(ledger, ports)
      }
      return null
    })
  )
}

async function serveLookup(context: Context, rawInput: unknown) {
  const caller = context.invocation
  const projectKey = caller?.projectKeys[0]
  if (
    caller?.kind !== 'plugin' ||
    !caller.authority ||
    !projectKey ||
    caller.projectKeys.length !== 1 ||
    !(await context.requests.verify({
      consumer: caller.subject,
      projectKey,
      name: 'lookup',
      version: OWNERSHIP_LOOKUP_VERSION,
      authority: caller.authority
    }))
  ) {
    throw new Error('scope_denied')
  }
  const catalog = await context.projects.catalog()
  if (!catalog.approved.includes(projectKey)) {
    return { version: 1, status: 'denied' }
  }
  return withStore(context, (db) => answerLookup(projectLedger(db, projectKey), catalog, rawInput))
}

async function followProjects(context: Context): Promise<void> {
  const { catalog, allowed } = await readCatalog(context)
  await withStore(context, async (db) => {
    db.forgetEvidenceExcept(catalog.approved)
    for (const projectKey of allowed) {
      try {
        const { ledger, ports } = reviewScope(context, db, catalog, projectKey)
        for (const change of ledger.changes.where('status', 'open')) {
          if (!resolveWorkspace(catalog, projectKey, change.workspaceId)) {
            closeChange(ledger, change.id, Date.now())
          }
        }
        for (const entry of ledger.consultations.list()) {
          if (entry.outcome === 'delegate') {
            openDelegated(ledger, entry, Date.now())
          }
        }
        await advanceConsultations(ledger, ports)
      } catch (error) {
        checkFence()
        console.error('Could not follow ownership questions', projectKey, error)
      }
    }
  })
}

export default definePlugin({
  prepare(registry) {
    disposed = false
    registry.command('open', () => ({ panelId: 'ownership' }))
    registry.command('panel.projects', listProjects)
    registry.command('panel.read', readPanel)
    registry.command('panel.action', runAction)
    registry.command('tools.dispatch', dispatchTool)
    registry.command('provide.lookup', serveLookup)
    registry.command('job.tick', async (context, rawInput) => {
      const { lease } = jobInput.parse(rawInput)
      await context.jobs.checkpoint({
        lease,
        checkpoint: {},
        status: 'queued',
        dueAt: Date.now() + JOB_INTERVAL_MS
      })
      await followProjects(context)
      return { ok: true }
    })
  },
  dispose() {
    disposed = true
  }
})
