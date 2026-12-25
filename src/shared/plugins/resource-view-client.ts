import { z } from 'zod'
import { PLUGIN_RESOURCE_VIEWS_CAPABILITY } from '../host-runtime-capabilities'
import { resourceViewDefinition } from './resource-view-definition'
import type {
  OpenedResourceView,
  ResourceViewChangeAnswer,
  ResourceViewDecisionAnswer,
  ResourceViewEntry,
  ResourceViewListAnswer,
  ResourceViewOpenAnswer
} from './resource-view-review'

/** The owner's connection to the host that keeps the views. */
export type ResourceViewPort = {
  capabilities: () => Promise<readonly string[]>
  list: (params: ResourceViewPlace) => Promise<unknown>
  open: (params: ResourceViewPlace & ViewToOpen) => Promise<unknown>
  decide: (params: ResourceViewPlace & ViewToDecide) => Promise<unknown>
  change: (params: ResourceViewPlace & ViewToChange) => Promise<unknown>
}
/** A phone or a sidebar knows its workspace. A chat card knows its project. */
export type ResourceViewPlace = { projectKey: string } | { workspace: string }
type ViewToOpen = { viewId: string; proposal: boolean }
type ViewToDecide = { viewId: string; token: string; decision: 'save' | 'decline' }
/** Without `restore`, the view is removed. */
type ViewToChange = { viewId: string; revision: number; restore?: number }
export type ResourceViewTrouble = {
  status: 'trouble'
  reason: 'unsupported_host' | 'unsupported_client' | 'unreachable'
}

const CHECK_MS = 15_000

/** Asks now and again after each answer, so a withdrawn field leaves an open view by itself. */
export function followHost<Answer>(
  ask: () => Promise<Answer>,
  show: (answer: Answer) => void
): () => void {
  let isStopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const check = async () => {
    const answer = await ask()
    if (!isStopped) {
      show(answer)
      timer = setTimeout(() => void check(), CHECK_MS)
    }
  }
  void check()
  return () => {
    isStopped = true
    clearTimeout(timer)
  }
}

/** Loose, because a newer host can say more than this app knows. */
const entries = z.object({
  projectKey: z.string(),
  views: z.array(
    z.object({
      viewId: z.string(),
      pluginKey: z.string(),
      pluginName: z.string(),
      title: z.string(),
      revision: z.number().nullable(),
      savedAt: z.number().nullable(),
      isWaiting: z.boolean(),
      earlier: z.array(z.object({ revision: z.number(), savedAt: z.number(), title: z.string() }))
    })
  )
})
const opened: z.ZodType<OpenedResourceView> = z.object({
  status: z.literal('open'),
  viewId: z.string(),
  revision: z.number().nullable(),
  // Checked again here, so a view from another version is never drawn by guesswork.
  definition: resourceViewDefinition,
  isSample: z.boolean(),
  sources: z.array(
    z.object({
      id: z.string(),
      provider: z.string(),
      type: z.string(),
      key: z.string(),
      schema: z.number(),
      state: z.enum(['current', 'stale', 'unavailable']),
      reason: z
        .enum([
          'not_enabled',
          'not_provided',
          'wrong_host',
          'unsupported_client',
          'unsupported_version',
          'replaced',
          'missing',
          'provider_failed',
          'not_permitted'
        ])
        .nullable()
        .catch('provider_failed'),
      observedAt: z.number().nullable(),
      fields: z.array(z.string()),
      withheld: z.array(z.string()),
      records: z.array(z.object({ id: z.string(), value: z.record(z.string(), z.unknown()) }))
    })
  ),
  pluginKey: z.string(),
  pluginName: z.string(),
  review: z
    .object({
      token: z.string(),
      canSave: z.boolean(),
      revises: z.number().nullable(),
      expiresAt: z.number()
    })
    .nullable()
})
const unavailable = z.object({
  status: z.literal('unavailable'),
  reason: z.enum(['missing', 'storage_unavailable'])
})
const listAnswer: z.ZodType<ResourceViewListAnswer> = z.union([entries, unavailable])
const openAnswer: z.ZodType<ResourceViewOpenAnswer> = z.union([opened, unavailable])

const refusedFor = <const Reasons extends readonly [string, ...string[]]>(reasons: Reasons) =>
  z.object({ status: z.literal('refused'), reason: z.enum(reasons) })
const decision: z.ZodType<ResourceViewDecisionAnswer> = z.union([
  z.object({ status: z.literal('saved'), revision: z.number() }),
  z.object({ status: z.literal('declined') }),
  refusedFor(['gone', 'stale_review', 'not_permitted', 'too_many_views', 'storage_unavailable'])
])
const change: z.ZodType<ResourceViewChangeAnswer> = z.union([
  z.object({ status: z.literal('removed') }),
  z.object({ status: z.literal('restored'), revision: z.number() }),
  refusedFor(['gone', 'changed', 'storage_unavailable'])
])

const trouble = (reason: ResourceViewTrouble['reason']): ResourceViewTrouble => ({
  status: 'trouble',
  reason
})

async function ask<Answer>(
  port: ResourceViewPort,
  call: () => Promise<unknown>,
  answer: z.ZodType<Answer>
): Promise<Answer | ResourceViewTrouble> {
  try {
    if (!(await port.capabilities()).includes(PLUGIN_RESOURCE_VIEWS_CAPABILITY)) {
      return trouble('unsupported_host')
    }
    const read = answer.safeParse(await call())
    return read.success ? read.data : trouble('unsupported_client')
  } catch {
    // Nothing is shown again until the host has said that it still may be.
    return trouble('unreachable')
  }
}

export const listResourceViews = (port: ResourceViewPort, place: ResourceViewPlace) =>
  ask(port, () => port.list(place), listAnswer)

export const openResourceView = (
  port: ResourceViewPort,
  place: ResourceViewPlace,
  view: ViewToOpen
) => ask(port, () => port.open({ ...place, ...view }), openAnswer)

/** What waits for review, or else what was saved of it. */
export async function openLatestResourceView(
  port: ResourceViewPort,
  place: ResourceViewPlace,
  viewId: string
) {
  const waiting = await openResourceView(port, place, { viewId, proposal: true })
  return waiting.status === 'unavailable' && waiting.reason === 'missing'
    ? openResourceView(port, place, { viewId, proposal: false })
    : waiting
}

export type ResourceViewRow = { entry: ResourceViewEntry; proposal: boolean }
/** A proposal to change a saved view stands beside it, so the owner can compare both. */
export function resourceViewRows(views: readonly ResourceViewEntry[]): ResourceViewRow[] {
  return views.flatMap((entry) => [
    ...(entry.isWaiting ? [{ entry, proposal: true }] : []),
    ...(entry.revision === null ? [] : [{ entry, proposal: false }])
  ])
}

export const decideResourceView = (
  port: ResourceViewPort,
  place: ResourceViewPlace,
  review: ViewToDecide
) => ask(port, () => port.decide({ ...place, ...review }), decision)

export const changeResourceView = (
  port: ResourceViewPort,
  place: ResourceViewPlace,
  target: ViewToChange
) => ask(port, () => port.change({ ...place, ...target }), change)
