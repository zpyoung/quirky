import { z } from 'zod'
import type { StoryEnvironment } from '../environment'
import type {
  ResourceEntry,
  ResourceSource
} from '../../../plugins/project-resources/src/resource-entry'
import type { Collection, Membership } from '../../../plugins/project-resources/src/collection'
import { routeTo } from '../../../plugins/project-resources/src/resource-route'

export const folderKey = 'folder:storybook-observatory'
export const repoId = 'storybook-observatory'
export const projectKey = `project:repo:${repoId}`
export const resourceId = 'res_00000000-0000-4000-8000-000000000001'
export const collectionId = 'col_00000000-0000-4000-8000-000000000001'
export const captureId = 'capture-observatory'
export const presetId = 'pre_00000000-0000-4000-8000-000000000001'
const draftId = 'start_00000000-0000-4000-8000-000000000001'
const at = Date.UTC(2026, 8, 15, 12)
const guideUrl = 'https://observatory.example/release-guide'
export const exampleLink = 'https://observatory.example/incident-log'
export const exampleText = 'Verify the staging collector before promoting the release.'
export const fileTarget = {
  kind: 'project-path',
  path: 'docs/incident-checklist.md',
  item: 'file'
} as const
export const goal = 'Review the release checklist and flag gaps in the rollback plan.'

const ok = <T>(value: T) => ({ ok: true, value })
const refused = (code: string) => ({ ok: false, code })
const targetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('url'), url: z.url() }),
  z.strictObject({ kind: z.literal('snippet'), text: z.string().trim().min(1).max(2000) }),
  z.strictObject({
    kind: z.literal('project-path'),
    path: z.literal(fileTarget.path),
    item: z.literal(fileTarget.item)
  })
])
const saveSchema = z.strictObject({
  projectKey: z.string(),
  operationId: z.uuid(),
  label: z.string().max(200).nullable(),
  target: targetSchema
})
const collection: Collection = {
  id: collectionId,
  name: 'Release readiness',
  size: 1,
  revision: 1,
  createdAt: at,
  updatedAt: at
}

export function createProjectResourcesData(environment: StoryEnvironment, screen: string) {
  const key = environment.workspace === 'folder' ? folderKey : projectKey
  const workspaceId =
    environment.workspace === 'folder' ? key : `worktree:${repoId}::/fixture/observatory`
  const workspaceName =
    environment.workspace === 'folder' ? 'Observatory folder' : 'Observatory main checkout'
  const projects = [
    { key, label: 'Observatory', kind: environment.workspace === 'folder' ? 'folder' : 'project' }
  ]
  const paired =
    screen === 'Paired library' ||
    screen === 'Paired history' ||
    environment.connection === 'remote'
  const empty = screen === 'Empty library' || environment.data === 'empty'
  const hasCheck = screen === 'Checks'
  const collectionList = empty ? [] : [collection]
  const guideName =
    environment.content === 'longNames'
      ? 'Release readiness and handoff guide for the Observatory ingestion and reporting teams'
      : environment.content === 'unicode'
        ? 'Release guide · 東京観測所'
        : 'Observatory release guide'
  const membership: Membership = {
    id: 'mem_00000000-0000-4000-8000-000000000001',
    collectionId,
    resourceId,
    purpose: 'Confirm the rollback and sign-off steps before releasing.',
    note: 'Use the staging steps before promoting any changes.',
    label: null,
    revision: 1,
    createdAt: at,
    updatedAt: at
  }
  const placements = [
    { membershipId: membership.id, resourceId, collectionId, collectionName: collection.name }
  ]
  const entry = (
    id: string,
    source: ResourceSource,
    label: string | null = null
  ): ResourceEntry => ({
    version: 5,
    id,
    source,
    scope: { hostId: 'local', projectKey: key },
    binding: { revision: 1, sourceRevision: null, boundAt: at },
    user: { label },
    visibility: id === resourceId ? 'agents' : 'people',
    excerpt: null,
    guidance: null,
    pinnedAt: id === resourceId ? at : null,
    revision: 1,
    provenance: { savedFrom: 'desktop' },
    createdAt: at,
    updatedAt: at
  })
  const guide = entry(resourceId, {
    kind: 'link',
    url: guideUrl,
    identity: guideUrl,
    name: guideName
  })
  const file = entry('res_00000000-0000-4000-8000-000000000002', {
    kind: 'project-path',
    item: 'file',
    path: 'docs/rollback.md',
    identity: 'docs/rollback.md',
    name: 'Rollback checklist'
  })
  const savedEntries = empty ? [] : [guide, file]
  if (!empty && environment.data === 'overloaded') {
    for (let index = 10; index < 35; index++) {
      const url = `https://observatory.example/runbook/${index}`
      savedEntries.push(
        entry(`res_00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, {
          kind: 'link',
          url,
          identity: url,
          name: `Observatory runbook ${index}`
        })
      )
    }
  }
  const health = {
    id: file.id,
    bindingRevision: 1,
    state: 'missing',
    reason: 'branch',
    coverage: 'presence',
    observedRevision: null,
    checkedAt: at,
    successor: null,
    repairs: []
  }
  const page = {
    placements: empty ? [] : placements,
    associations: [],
    inherited: [],
    starts: [],
    health: hasCheck ? [health] : [],
    nextCursor: null
  }
  const historyItem = {
    id: 'start_00000000-0000-4000-8000-000000000002',
    state: 'applied',
    worker: 'started',
    instructions: 'sent',
    target: 'task',
    summary: 'Check the staging release notes',
    placeName: workspaceName,
    updatedAt: at,
    createdAt: at,
    sentAt: at,
    canSend: false,
    reference: null
  }
  const draft = {
    id: draftId,
    state: 'draft',
    target: 'task',
    summary: 'Review the rollback plan',
    placeName: workspaceName,
    updatedAt: at,
    createdAt: at,
    sentAt: null,
    canSend: true,
    reason: null,
    digest: '1'.repeat(64),
    preset: null,
    preview: {
      target: 'task',
      goal,
      workspace: { id: workspaceId, name: workspaceName },
      agent: 'codex',
      surface: 'chat',
      permissionMode: 'ask',
      resources: [
        {
          id: resourceId,
          title: guideName,
          revision: 1,
          includedText: null,
          health: { state: 'current', observedRevision: null }
        }
      ],
      prompt: `${goal}\n\nReference: ${guideName} (${guideUrl})`
    }
  }
  let failProjects =
    screen === 'Unavailable' || environment.data === 'error' || environment.connection === 'offline'
  let failSave = screen === 'Save retry'
  const completed = new Map<string, ResourceEntry>()

  function invoke(id: string, raw: unknown) {
    const args = z.record(z.string(), z.unknown()).parse(raw ?? {})
    if (id === 'panel.projects') {
      if (!z.strictObject({}).safeParse(args).success) {
        throw new Error('Unexpected project request')
      }
      if (failProjects) {
        failProjects = false
        throw new Error('Project Resources did not respond')
      }
      return { projects: screen === 'No project access' ? [] : projects, canEdit: !paired }
    }
    if (id !== 'resources.search' && args.projectKey !== key) {
      return refused('scope_denied')
    }
    switch (id) {
      case 'resources.list': {
        if (screen === 'Loading' || environment.connection === 'reconnecting') {
          return new Promise<never>(() => {})
        }
        const { only, attention } = z
          .object({ only: z.string().optional(), attention: z.boolean().optional() })
          .parse(args)
        return ok({
          ...page,
          items: savedEntries.filter(
            (item) =>
              (!only || item.id === only) && (!attention || (hasCheck && item.id === file.id))
          )
        })
      }
      case 'collections.list':
        return ok({ items: collectionList, attention: hasCheck ? 1 : 0, workstreams: [] })
      case 'collections.read':
        return args.id === collectionId && !empty
          ? ok({ ...page, collection, items: [{ entry: guide, membership }] })
          : refused('not_found')
      case 'resources.save': {
        if (paired) {
          return refused('desktop_only')
        }
        const result = saveSchema.safeParse(args)
        if (!result.success) {
          return refused('invalid_address')
        }
        if (failSave) {
          failSave = false
          throw new Error('The first save timed out')
        }
        const { label, operationId, target } = result.data
        const previous = completed.get(operationId)
        if (previous) {
          return ok({ status: 'saved', entry: previous })
        }
        const source: ResourceSource =
          target.kind === 'url'
            ? { ...target, kind: 'link', identity: target.url, name: new URL(target.url).hostname }
            : target.kind === 'snippet'
              ? { ...target, identity: target.text, name: target.text.split('\n')[0] }
              : { ...target, identity: target.path, name: target.path }
        const existing = savedEntries.find((item) => item.source.identity === source.identity)
        if (existing) {
          return ok({ status: 'existing', entry: existing })
        }
        const saved = entry(
          `res_00000000-0000-4000-8000-${String(100 + completed.size).padStart(12, '0')}`,
          source,
          label
        )
        completed.set(operationId, saved)
        savedEntries.unshift(saved)
        return ok({ status: 'saved', entry: saved })
      }
      case 'files.pick':
        return !paired && args.item === 'file' && z.uuid().safeParse(args.operationId).success
          ? ok({ status: 'picked', target: fileTarget, checkout: null })
          : ok({ status: 'unsupported' })
      case 'captures.review':
        return args.captureId === captureId
          ? ok({
              draft: {
                captureId,
                projectKey: key,
                suggestedProjectKey: key,
                title: 'Release discussion',
                source: {
                  kind: 'chat',
                  name: 'Release discussion',
                  identity: 'release-discussion'
                },
                excerpt: { text: exampleText, shortened: false }
              }
            })
          : refused('not_found')
      case 'captures.save': {
        const capture = z
          .object({
            captureId: z.literal(captureId),
            operationId: z.uuid(),
            title: z.string().trim().min(1).max(200),
            visibility: z.enum(['people', 'agents']),
            keepText: z.boolean(),
            addTo: z.null()
          })
          .safeParse(args)
        if (!capture.success || paired) {
          return refused('invalid_input')
        }
        const { operationId, title, visibility, keepText } = capture.data
        const saved = completed.get(operationId) ?? {
          ...entry(
            'res_00000000-0000-4000-8000-000000000099',
            { kind: 'chat', identity: 'release-discussion', name: 'Release discussion' },
            title
          ),
          visibility,
          excerpt: keepText ? exampleText : null
        }
        if (!completed.has(operationId)) {
          completed.set(operationId, saved)
          savedEntries.unshift(saved)
        }
        return ok({ status: 'saved', entry: saved })
      }
      case 'manifest.read':
      case 'suggestions.list':
        return refused('unavailable')
      case 'resources.search': {
        const query = z.string().trim().min(1).max(200).parse(args.query).toLowerCase()
        const items = savedEntries
          .filter(({ source, user }) => (user.label ?? source.name).toLowerCase().includes(query))
          .map((item) => ({
            id: item.id,
            title: item.user.label ?? item.source.name,
            source: item.source,
            projectKey: key,
            project: 'Observatory',
            matches: [],
            uses: [],
            useCount: 0,
            collectionId: null,
            route: routeTo(item.id)
          }))
        return ok({ items, total: items.length, nextCursor: null })
      }
      case 'resources.check': {
        const ids = z.array(z.string()).parse(args.ids)
        return ok({
          states: hasCheck && ids.includes(file.id) ? [{ id: file.id, health, checked: true }] : []
        })
      }
      case 'resources.refresh':
        return ok({
          states: hasCheck ? [{ id: file.id, health, checked: true }] : [],
          nextCursor: null,
          total: hasCheck ? 1 : 0
        })
      case 'resources.pin': {
        const request = z
          .object({
            id: z.string(),
            pinned: z.boolean(),
            expectedRevision: z.int(),
            operationId: z.uuid()
          })
          .parse(args)
        const item = savedEntries.find((candidate) => candidate.id === request.id)
        if (!item || paired) {
          return refused('not_found')
        }
        if (request.expectedRevision !== item.revision) {
          return refused('revision_conflict')
        }
        item.pinnedAt = request.pinned ? at : null
        item.revision += 1
        return ok({ entry: item })
      }
      case 'home.read': {
        const items = savedEntries
          .filter((item) => item.pinnedAt !== null)
          .map((item) => ({
            entry: item,
            shelf: item.id === resourceId ? 'documentation' : 'pins'
          }))
        return ok({
          layout: { compact: false, collapsed: [], updates: 'off' },
          order: { revision: 1 },
          pins: { items, health: [], total: items.length, nextCursor: null },
          note: null
        })
      }
      case 'home.section':
        return ['decisions', 'workstreams', 'sessions', 'runs'].some(
          (section) => section === args.section
        )
          ? ok({ state: 'ready', checkedAt: at, items: [], total: 0 })
          : refused('not_found')
      case 'presets.list':
        return ok({
          items: empty ? [] : [{ id: presetId, name: 'Release desk', entries: 1, revision: 1 }],
          places: [{ place: workspaceId, name: workspaceName, kind: environment.workspace }],
          unfinished: []
        })
      case 'presets.preview':
        return args.presetId === presetId && args.place === workspaceId
          ? ok({
              name: 'Release desk',
              runId: 'preset-run-observatory',
              revision: 1,
              digest: '2'.repeat(64),
              neverOpened: false,
              toOpen: 1,
              steps: [
                {
                  step: { kind: 'resource', id: 'step-guide', required: true, resourceId },
                  entry: guide,
                  outcome: 'open',
                  notes: []
                }
              ]
            })
          : refused('not_found')
      case 'starts.options':
        return ok({
          workspaceId,
          workspaces: [{ id: workspaceId, name: workspaceName, problem: null }],
          agents: [{ id: 'codex', label: 'Codex', isDefault: true }],
          coordinators: [],
          targets: { task: null, investigation: 'no_claude', loop: null, workstream: 'not_enabled' }
        })
      case 'starts.list':
        return ok({
          items: empty
            ? []
            : screen === 'Start work preview'
              ? [draft, historyItem]
              : [historyItem],
          nextCursor: null
        })
      case 'starts.plan':
        return !paired &&
          args.target === 'task' &&
          args.workspaceId === workspaceId &&
          typeof args.goal === 'string' &&
          args.goal.trim()
          ? ok({
              ...draft,
              preview: {
                ...draft.preview,
                goal: args.goal,
                prompt: `${args.goal}\n\nReference: ${guideName} (${guideUrl})`
              }
            })
          : refused('invalid_input')
      default:
        throw new Error(`Unavailable Project Resources preview command: ${id}`)
    }
  }
  return { key, invoke }
}
