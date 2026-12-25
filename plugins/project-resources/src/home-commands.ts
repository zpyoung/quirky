import { z } from 'zod'
import { describeScopes, type ResourceContext } from './approved-projects'
import { WORKSTREAMS } from './association'
import { openOrigin } from './captured-origin'
import { readSection } from './home-sections'
import { PIPELINES } from './live-binding'
import { homeLayoutSchema, homeSectionSchema, shelfSchema } from './project-home'
import { scopeOptions } from './scope-options'
import {
  checkCommand,
  expectedRevision,
  hostCommand,
  id,
  operationId,
  pageInput,
  projectKey,
  projectsCommand,
  readCommand,
  writeCommand,
  type Command
} from './scoped-command'
import { handoffSchema, refuseCredentials } from './user-text'
import { healthOfEntries, visibleTo } from './visible-entry'

/** The sidebar's own ID for a project's home. It says nothing about the project. */
export const HOME_RESOURCE = 'home'

const readInput = z.strictObject({ projectKey, ...pageInput })
const sectionInput = z.strictObject({ projectKey, section: homeSectionSchema })
const noteInput = z.strictObject({
  projectKey,
  operationId,
  expectedRevision,
  lastOutcome: handoffSchema.nullable(),
  nextStep: handoffSchema.nullable()
})
const layoutInput = z.strictObject({ projectKey, operationId, layout: homeLayoutSchema })
const arrangeInput = z.strictObject({
  projectKey,
  operationId,
  id,
  /** The revision of the pins' order, not of the resource. */
  expectedRevision,
  shelf: shelfSchema.optional(),
  /** The pin to follow, or null to go first. */
  after: id.nullable().optional()
})
const openInput = z.strictObject({
  projectKey,
  item: z.strictObject({
    kind: z.enum(['workstream', 'run', 'output', 'session', 'decision']),
    id: z.string().min(1).max(256)
  })
})
const sidebarInput = z.object({})

async function openItem(
  context: ResourceContext,
  key: string,
  { kind, id: itemId }: z.infer<typeof openInput>['item']
) {
  if (kind === 'session' || kind === 'decision') {
    const { result } = await context.projectActivity.open({
      projectKey: key,
      item: { kind, id: itemId }
    })
    switch (result) {
      case 'opened':
        return { opened: true, state: 'available' }
      case 'missing':
        return { opened: false, state: 'missing' }
      case 'unavailable':
        return { opened: false, state: 'unsupported' }
    }
  }
  return openOrigin(context, key, {
    kind: 'record',
    pluginKey: kind === 'workstream' ? WORKSTREAMS : PIPELINES,
    type: kind,
    id: itemId
  })
}

const firstLine = (text: string | null) => text?.split('\n')[0]?.trim().slice(0, 200) ?? ''

export const homeCommands: Readonly<Record<string, Command>> = {
  /** Only what this plugin keeps, so it never waits for anyone else. */
  'home.read': readCommand(readInput, (call) => {
    const { home, input, caller } = call
    const { items, total, nextCursor } = home.pins(input)
    return {
      note: home.note(),
      layout: home.layout(),
      order: home.order(),
      pins: {
        items: items.map(({ entry, shelf }) => ({ entry: visibleTo(caller, entry), shelf })),
        health: healthOfEntries(
          call,
          items.map(({ entry }) => entry)
        ),
        total,
        nextCursor
      }
    }
  }),
  /** Asks first and checks the grant after, so nothing is shown from a project it has lost. */
  'home.section': checkCommand(
    sectionInput,
    (context, input) => readSection(context, input.projectKey, input.section),
    ({ prepared }) => prepared,
    async (_context, answer) => answer
  ),
  'home.note': writeCommand(
    'home.note',
    noteInput,
    ({ home, input }) => {
      refuseCredentials(input.lastOutcome, input.nextStep)
      home.writeNote(input.expectedRevision, input)
      return { subjectId: HOME_RESOURCE, outcome: 'updated' }
    },
    ({ home }) => ({ note: home.note() })
  ),
  'home.layout': writeCommand(
    'home.layout',
    layoutInput,
    ({ home, input }) => {
      home.writeLayout(input.layout)
      return { subjectId: HOME_RESOURCE, outcome: 'updated' }
    },
    ({ home }) => ({ layout: home.layout() })
  ),
  'home.arrange': writeCommand(
    'home.arrange',
    arrangeInput,
    ({ home, input }) => {
      home.arrange(input.id, input.expectedRevision, input)
      return { subjectId: input.id, outcome: 'moved' }
    },
    ({ home }) => ({ order: home.order() })
  ),
  /** Shows one listed item on the surface that owns it. */
  'home.open': hostCommand(
    openInput,
    'desktop',
    () => null,
    (context, _nothing, input) => openItem(context, input.projectKey, input.item)
  )
}

const listHomes = projectsCommand(sidebarInput, ({ catalog, projectKeys, storesOf }) => ({
  sidebarItems: scopeOptions(describeScopes(catalog, new Set(projectKeys)), (kind) => kind)
    .slice(0, 500)
    .map(({ key, text }) => {
      const description = firstLine(storesOf(key).home.note().nextStep)
      return {
        projectKey: key,
        resourceId: HOME_RESOURCE,
        title: text.slice(0, 256),
        ...(description ? { description } : {})
      }
    })
}))

/** One home for each approved project, with its next step. The sidebar reads the bare list. */
export async function homeSidebar(
  context: ResourceContext,
  checkGeneration: () => void
): Promise<object> {
  const result = await listHomes(context, {}, checkGeneration)
  return result.ok && typeof result.value === 'object' && result.value !== null
    ? result.value
    : { sidebarItems: [] }
}
