import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Context, Invocation } from '@quirky/plugin-sdk'
import { asSavedData } from '@quirky/plugin-sdk/handoff'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { z } from 'zod'
import { initialize } from '../../plugins/issues/src/profile.mjs'
import issues from '../../plugins/issues/src/worker'
import { createFrozenInputs } from '../../plugins/pipelines/src/worker-frozen-inputs'
import { stageBriefSchema } from '../../plugins/pipelines/src/engine/stage-brief-limit'
import { copyOf } from '../../plugins/project-resources/src/fixtures/copied-text'
import { textProblem } from '../../plugins/project-resources/src/frozen-input'
import { storesOf } from '../../plugins/project-resources/src/project-stores'
import { openResourcesDb } from '../../plugins/project-resources/src/store/resources-db'
import projectResources from '../../plugins/project-resources/src/worker'
import { createLoopFrozenInputs } from '../../src/main/fork-loops/loop-frozen-inputs'
import type { ValidDiscoveredPlugin } from '../../src/main/plugins/plugin-discovery'
import { createProviderReads } from '../../src/main/plugins/plugin-provider-read'
import { sendPluginRequest, verifyPluginRequest } from '../../src/main/plugins/plugin-requests'
import type { PluginWorkerHandle } from '../../src/main/plugins/plugin-host-process'
import { pluginManifestSchema } from '../../src/shared/plugins/plugin-manifest'

const NOTES = 'folder:notes'
const RESOURCES = 'quirky.project-resources'
const ISSUES = 'quirky.issues'
const PIPELINES = 'quirky.pipelines'
const LOOPS = { kind: 'desktop', subject: 'loops' } as const
const WIDE = '\u{1f4c4}'

let host: Awaited<ReturnType<typeof startHost>>
beforeEach(async () => {
  host = await startHost()
})
// Issues isn't disposed, because it can't be prepared again after that. The app starts a new process.
afterEach(() => {
  projectResources.dispose?.()
  rmSync(host.directory, { recursive: true, force: true })
})

function discovered(id: string): ValidDiscoveredPlugin {
  const file = readFileSync(`plugins/${id}/quirky-plugin.json`, 'utf8')
  return {
    manifest: pluginManifestSchema.parse(JSON.parse(file.replaceAll('__FIRST_V2_HOST__', '2.0.0'))),
    pluginKey: `quirky.${id}`,
    projectScopes: [NOTES],
    rootDir: '',
    isDev: false,
    contentHash: null,
    consentFingerprint: id,
    generation: 'one'
  }
}
const handlersOf = ({ manifest: { contributes } }: ValidDiscoveredPlugin) => [
  ...contributes.commands.filter(({ openPanel }) => !openPanel).map(({ id }) => id),
  ...(contributes.provides ?? []).map(({ handler }) => handler)
]

/** The shipped Issues, Project Resources and Pipelines adapter, joined by the host's own routes and size limits. */
async function startHost() {
  const directory = mkdtempSync(join(tmpdir(), 'frozen-input-contracts-'))
  for (const pluginKey of [ISSUES, RESOURCES]) {
    mkdirSync(join(directory, pluginKey))
  }
  const records = new DatabaseSync(join(directory, ISSUES, 'records.db'))
  initialize(records)
  records.prepare('INSERT INTO setup VALUES(1,?)').run('{}')
  records.close()

  const enabled = new Map(
    ['issues', 'project-resources', 'pipelines'].map((id) => [`quirky.${id}`, discovered(id)])
  )
  const find = (key: string) => enabled.get(key)
  const required = (key: string) => {
    const plugin = find(key)
    if (!plugin) {
      throw new Error(`${key} is off`)
    }
    return plugin
  }
  const running = {
    [ISSUES]: await preparePlugin(issues, handlersOf(required(ISSUES)), ['pullRequest.observed']),
    [RESOURCES]: await preparePlugin(projectResources, handlersOf(required(RESOURCES)))
  }
  const projects = {
    projects: [],
    repos: [],
    groups: [],
    folders: [{ id: 'notes', name: WIDE.repeat(300), projectGroupId: null }],
    worktrees: []
  }

  const context = (pluginKey: string, invocation: Context['invocation']) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the commands exercised here use only these supplied host capabilities.
    ({
      invocation,
      profile: { directory: async () => ({ path: join(directory, pluginKey), generation: 'one' }) },
      projects: { catalog: async () => ({ ...projects, approved: [NOTES], detached: [] }) },
      requests: {
        send: (request: unknown) =>
          sendPluginRequest(required(pluginKey), request, find, () => true, ensure),
        verify: async (request: unknown) =>
          verifyPluginRequest(required(pluginKey), request, find, () => true)
      }
    }) as unknown as Context
  const ensure = async ({ pluginKey }: ValidDiscoveredPlugin): Promise<PluginWorkerHandle> => ({
    commands: [],
    lastActivityAt: () => 0,
    deliverEvent: () => {},
    inFlightCount: () => 0,
    dispose: async () => {},
    kill: () => {},
    onExit: () => {},
    invokeCommand: (id, input, invocation) =>
      running[pluginKey === ISSUES ? ISSUES : RESOURCES](id, context(pluginKey, invocation), input)
  })
  const reads = createProviderReads(
    { whenReady: async () => {}, options: { projectCatalog: async () => projects } },
    (key) => find(key) ?? null,
    ensure
  )

  const openForLoop = createLoopFrozenInputs(
    () => ({ providers: reads }),
    () => 'Nightly review'
  )
  const { readResource: openForRun } = createFrozenInputs({
    requests: {
      send: (request) => sendPluginRequest(required(PIPELINES), request, find, () => true, ensure)
    }
  })
  const owner: Invocation = { kind: 'desktop', subject: 'owner', projectKeys: [NOTES] }
  let operations = 0
  return {
    directory,
    issues: (command: string, input: object) =>
      running[ISSUES](command, context(ISSUES, owner), input),
    freeze: (id: string) =>
      running[RESOURCES]('inputs.freeze', context(RESOURCES, owner), {
        projectKey: NOTES,
        operationId: `operation-${(operations += 1)}`,
        id,
        expectedBindingRevision: 1
      }),
    /** As the app asks for a loop that is about to give the copy to a session. */
    open: (ref: z.infer<typeof refSchema>) =>
      openForLoop(
        { ...ref, provider: RESOURCES, required: true },
        { loopId: 'loop-1', worktreeId: NOTES, agent: 'claude' }
      ),
    /** As Pipelines asks for a stage that is about to start an agent. */
    openInRun: (ref: z.infer<typeof refSchema>) =>
      openForRun?.(
        { ...ref, provider: RESOURCES, required: true },
        { run: { projectKey: NOTES, runId: 'run-1', pipelineName: 'Fix' }, memberKey: 'primary' }
      ),
    /** As the app asks for the form that chooses copies. */
    async list(input: object): Promise<unknown> {
      const name = 'inputs.list'
      const place = { pluginKey: RESOURCES, workspace: NOTES }
      const answer = await reads.read({ ...place, name, version: 1, input }, LOOPS)
      return answer.available ? answer.result : answer
    },
    inStores<T>(work: (stores: ReturnType<typeof storesOf>) => T): T {
      const db = openResourcesDb(join(directory, RESOURCES))
      try {
        return work(storesOf(db, NOTES))
      } finally {
        db.close()
      }
    }
  }
}

const filedSchema = z.object({
  ok: z.literal(true),
  value: z.object({ issue: z.object({ id: z.string() }) })
})
const refSchema = z.object({ id: z.string(), revision: z.string(), digest: z.string() })
const savedSchema = z.object({ ok: z.literal(true), value: z.object({ copy: refSchema }) })
const pageSchema = z.object({
  value: z.object({
    items: z.array(z.looseObject({ origin: z.object({ workspace: z.string() }) })),
    nextCursor: z.string().nullable()
  })
})

const describe = async (id: string, description: string) =>
  expect(await host.issues('update', { id, description })).toMatchObject({ ok: true })
/** An issue, and the bookmark of it that agents may use. */
async function saveIssue() {
  const target = { project: NOTES }
  const { issue } = filedSchema.parse(
    await host.issues('create', { target, title: 'Raise the limit', kind: 'task' })
  ).value
  const { subjectId } = host.inStores(({ resources }) =>
    resources.save({
      source: {
        kind: 'record',
        identity: JSON.stringify([ISSUES, 'issue', issue.id]),
        name: issue.id,
        pluginKey: ISSUES,
        recordType: 'issue',
        recordId: issue.id,
        recordRevision: '1'
      },
      label: null,
      provenance: { savedFrom: 'desktop' },
      visibility: 'agents'
    })
  )
  return { issueId: issue.id, resourceId: subjectId }
}

it('keeps what an issue said, whatever happens to the issue later', async () => {
  const { issueId, resourceId } = await saveIssue()
  await describe(issueId, 'Keep it at 40.')
  const { copy } = savedSchema.parse(await host.freeze(resourceId)).value
  await describe(issueId, 'Raise it to 50.')
  const text = 'Title: Raise the limit\nStatus: backlog\n\nDescription:\nKeep it at 40.'
  expect(await host.open(copy)).toMatchObject({ grant: 'active', digest: copy.digest, text })

  expect(await host.openInRun(copy)).toEqual(await host.open(copy))

  await describe(issueId, 'x'.repeat(70_000))
  expect(await host.freeze(resourceId)).toMatchObject({ ok: false, code: 'copy_too_large' })
  expect(await host.open(copy)).toMatchObject({ text })
})

it.each([
  ['plain', 'x'],
  ['Chinese', '限'],
  ['quote-heavy', '"'],
  ['backslash-heavy', '\\'],
  ['many-line', 'a\n']
])('delivers the largest %s text it accepts through the host and into a stage', async (_, part) => {
  const { issueId, resourceId } = await saveIssue()
  const head = 'Title: Raise the limit\nStatus: backlog\n\nDescription:\n'
  let repeats = 0
  for (let step = 32_768; step >= 1; step /= 2) {
    if (textProblem(head + part.repeat(repeats + step)) === null) {
      repeats += step
    }
  }
  await describe(issueId, part.repeat(repeats + 1))
  expect(await host.freeze(resourceId)).toMatchObject({ code: 'copy_too_large' })
  await describe(issueId, part.repeat(repeats))
  const { copy } = savedSchema.parse(await host.freeze(resourceId)).value
  const text = head + part.repeat(repeats)
  expect(await host.open(copy)).toMatchObject({ problem: null, text })
  const brief = `${'Goal and evidence. '.repeat(400)}\n${asSavedData(text)}`
  expect(stageBriefSchema.safeParse(brief).success).toBe(true)
})

it('fits the longest page of copies in one answer', async () => {
  host.inStores(({ inputs }) => {
    const { source } = copyOf('')
    const wide = { label: WIDE.repeat(200), revisionOf: `record:${'\\'.repeat(180)}` }
    for (let n = 0; n < 26; n += 1) {
      const more = { ...wide, source: { ...source, workspace: NOTES } }
      inputs.save(
        { id: `res_${n}`, binding: { revision: 1, sourceRevision: null, boundAt: 1 } },
        copyOf(`v${n}`, more),
        0
      )
    }
  })
  const { items, nextCursor } = pageSchema.parse(await host.list({ limit: 25 })).value
  expect(items).toHaveLength(25)
  expect(items[0]?.origin.workspace).toBe(WIDE.repeat(200))
  expect(nextCursor).not.toBeNull()
})
