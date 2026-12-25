import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { z } from 'zod'
import type { ResourceEntry } from '../resource-entry'
import { APP, entryOf, nextOperation, PAGE, type prepareResourceCommands } from './command-caller'

export const WORKTREE = 'worktree:repo-app::/work/app'

const startSchema = z.object({
  ok: z.literal(true),
  value: z.looseObject({
    id: z.string(),
    digest: z.string(),
    state: z.string(),
    canSend: z.boolean(),
    preview: z.looseObject({ prompt: z.string(), title: z.string() }).nullable().optional()
  })
})
export const startOf = (reply: unknown) => startSchema.parse(reply).value
const backlinksSchema = z.object({
  ok: z.literal(true),
  value: z.object({ items: z.array(z.looseObject({ id: z.string(), kind: z.string() })) })
})

type Commands = Pick<ReturnType<typeof prepareResourceCommands>, 'host' | 'call' | 'save'>

/** What a person does before and after they press the start button. */
export function prepareStarts({ host, call, save }: Commands) {
  const share = async (entry: ResourceEntry) =>
    entryOf(
      await call('resources.share', {
        projectKey: entry.scope.projectKey,
        operationId: nextOperation(),
        id: entry.id,
        expectedRevision: entry.revision,
        visibility: 'agents'
      })
    ).entry
  return {
    share,
    async shared(projectKey = APP, url = PAGE) {
      return share((await save(projectKey, url, 'Guide')).entry)
    },
    async sharedTarget(target: object, projectKey = APP, label: string | null = null) {
      const input = { projectKey, operationId: nextOperation(), target, label }
      return share(entryOf(await call('resources.save', input)).entry)
    },
    plan: (resources: { id: string }[], input: object = {}) =>
      call('starts.plan', {
        projectKey: APP,
        target: 'task',
        goal: 'Fix the login page',
        workspaceId: WORKTREE,
        agent: 'claude',
        resources: resources.map(({ id }) => ({ id })),
        ...input
      }),
    confirm: ({ id, digest }: { id: string; digest: string }, projectKey = APP) =>
      call('starts.confirm', { projectKey, id, digest }),
    check: ({ id }: { id: string }, projectKey = APP) => call('starts.check', { projectKey, id }),
    cancel: ({ id }: { id: string }, projectKey = APP) => call('starts.cancel', { projectKey, id }),
    async backlinks({ id }: { id: string }, projectKey = APP) {
      return backlinksSchema.parse(await call('resources.backlinks', { projectKey, id })).value
        .items
    },
    /** Requests that could have made something run outside this plugin. */
    sends: () =>
      host.sessions.launch.mock.calls.length +
      host.sessions.draftLoop.mock.calls.length +
      host.requests.send.mock.calls.filter(([{ name }]) => name === 'work.createFromResources')
        .length,
    inStore<T>(work: (db: DatabaseSync) => T): T {
      const db = new DatabaseSync(join(host.directory, 'project-resources.db'))
      try {
        return work(db)
      } finally {
        db.close()
      }
    }
  }
}
