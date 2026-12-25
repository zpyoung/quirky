import type { FileReferenceInspection, Invocation } from '@quirky/plugin-sdk'
import { expect } from 'vitest'
import { z } from 'zod'
import { APP, type prepareResourceCommands } from './command-caller'
import { WORKTREE } from './planned-start'
import { stepId } from './saved-presets'

const previewSchema = z.object({
  ok: z.literal(true),
  value: z.looseObject({
    presetId: z.string(),
    revision: z.number(),
    digest: z.string(),
    runId: z.string(),
    neverOpened: z.boolean(),
    isBlocked: z.boolean(),
    steps: z.array(
      z.looseObject({
        outcome: z.string(),
        reason: z.string().nullable(),
        notes: z.array(z.string())
      })
    )
  })
})
const runSchema = z.object({
  ok: z.literal(true),
  value: z.looseObject({
    runId: z.string(),
    isCurrent: z.boolean(),
    isComplete: z.boolean(),
    canStart: z.boolean(),
    steps: z.array(
      z.looseObject({
        status: z.string(),
        reason: z.string().nullable(),
        canTryAgain: z.boolean(),
        isTooOld: z.boolean()
      })
    )
  })
})
export type Preview = z.infer<typeof previewSchema>['value'] & { place: string }
export const runOf = (reply: unknown) => runSchema.parse(reply).value
/** What became of each step, as `skipped/offline` where there is a reason. */
export const statusesOf = (reply: unknown): string[] =>
  runOf(reply).steps.map(({ status, reason }) => (reason ? `${status}/${reason}` : status))

type Tab = { operationId: string; item: string; isOpen: boolean }
type Commands = Pick<ReturnType<typeof prepareResourceCommands>, 'host' | 'call'>

/** What a person does with a preset, and a workspace that keeps what was opened in it. */
export function prepareOpenedPresets({ host, call }: Commands) {
  const ask = (command: string, input: object, caller?: Invocation) =>
    call(`presets.${command}`, { projectKey: APP, ...input }, caller)
  const press = ({ runId, presetId, revision, digest, place }: Preview) =>
    ask('open', { runId, presetId, revision, digest, place })
  async function preview(presetId: string, place = WORKTREE): Promise<Preview> {
    return { ...previewSchema.parse(await ask('preview', { presetId, place })).value, place }
  }
  return {
    ask,
    preview,
    press,
    /** Previews it and agrees at once. */
    open: async (presetId: string) => press(await preview(presetId)),
    startTerminal: (reply: unknown, n: number, title = 'Server') =>
      ask('startTerminal', {
        runId: runOf(reply).runId,
        stepId: stepId(n),
        reviewed: { workspaceId: WORKTREE, title }
      }),
    goOn: (reply: unknown) => ask('resume', { runId: runOf(reply).runId }),
    tryAgain: (reply: unknown, n: number, choice?: 'use' | 'open') =>
      ask('resume', { runId: runOf(reply).runId, stepId: stepId(n), choice }),
    async refuses(reply: Promise<unknown>, code: string): Promise<void> {
      expect(await reply).toMatchObject({ ok: false, code })
    },
    /** What stands at a path. Everything else is there and as it was. */
    filesAre: (byPath: Record<string, FileReferenceInspection>) =>
      host.files.inspect.mockImplementation(async ({ references }) => ({
        results: references.map(
          ({ place }) => ('path' in place && byPath[place.path]) || { state: 'available' }
        )
      })),
    /** Finds a tab by its operation or its page, and never opens a second one for either. */
    keepTabs(): Tab[] {
      const tabs: Tab[] = []
      const find = (operationId: string | undefined, item: string) =>
        tabs.find((tab) => tab.operationId === operationId) ??
        tabs.find((tab) => tab.isOpen && tab.item === item && item !== 'terminal')
      const nameOf = (item: { kind: string }) =>
        item.kind === 'terminal' ? 'terminal' : JSON.stringify(item)
      host.tabs.find.mockImplementation(async ({ items }) => ({
        neverOpened: false,
        items: items.map(({ operationId, item }) => {
          const tab = find(operationId, nameOf(item))
          return { state: tab?.isOpen ? 'open' : tab?.item === 'terminal' ? 'closed' : 'absent' }
        })
      }))
      host.tabs.open.mockImplementation(async ({ operationId, item }) => {
        if (find(operationId, nameOf(item))?.isOpen) {
          return { status: 'reused' }
        }
        tabs.push({ operationId, item: nameOf(item), isOpen: true })
        return { status: 'opened' }
      })
      host.tabs.startTerminal.mockImplementation(async ({ operationId }) => {
        const tab = find(operationId, 'terminal')
        if (tab) {
          return { status: tab.isOpen ? 'exists' : 'closed' }
        }
        tabs.push({ operationId, item: 'terminal', isOpen: true })
        return { status: 'started' }
      })
      return tabs
    }
  }
}
