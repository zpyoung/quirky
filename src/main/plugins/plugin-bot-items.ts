import { z } from 'zod'
import { BOT_OPEN_ITEM_STATUSES, type BotItem } from '../../shared/bots/bot-types'
import { botAction, botProject } from '../../shared/plugins/plugin-workflows'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { approvedCatalog, type ProjectIdentities } from './plugin-project-scopes'
import type { PluginServiceOptions } from './plugin-service-options'
import { operationDigest } from './plugin-workflow-store'

const grants = z.record(z.string(), z.record(z.string(), z.array(z.string().min(1)).max(100)))

function allowedBots(pluginKey: string, projectKey: string) {
  try {
    const permissions = grants.parse(JSON.parse(process.env.QUIRKY_PLUGIN_BOT_SCOPES ?? '{}'))
    return new Set(permissions[pluginKey]?.[projectKey] ?? [])
  } catch {
    return new Set<string>()
  }
}

export async function scopedBotItems(
  plugin: ValidDiscoveredPlugin,
  method: 'botItems.list' | 'botItems.execute',
  input: unknown,
  runtime: PluginServiceOptions['botRuntime'],
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  call: (method: string, data: unknown) => Promise<unknown>,
  check: () => void
) {
  const request =
    method === 'botItems.list'
      ? { ...botProject.parse(input), action: 'list' as const }
      : botAction.parse(input)
  const { projectKey } = request
  const { pluginKey, manifest } = plugin
  const permitted = () => {
    check()
    if (
      !plugin.projectScopes?.includes(projectKey) ||
      manifest.requires?.botItems !== 1 ||
      !manifest.capabilities.some((c) => c.kind === 'botItems:send')
    ) {
      throw new Error('scope_denied')
    }
    return allowedBots(pluginKey, projectKey)
  }
  const bots = runtime?.()
  const authorized = permitted()
  if (!bots || !catalog || !authorized.size) {
    if (method === 'botItems.list') {
      return []
    }
    throw new Error('scope_denied')
  }
  if (approvedCatalog(await catalog(), [projectKey]).detached.length) {
    throw new Error('scope_denied')
  }
  const confirm = () => {
    const current = permitted()
    if (runtime?.() !== bots) {
      throw new Error('stale_generation')
    }
    return (id: string) => authorized.has(id) && current.has(id)
  }
  if (request.action === 'list') {
    const allowed = confirm()
    return bots.store
      .listBots()
      .filter((bot) => allowed(bot.id))
      .map(({ id, name }) => ({ id, name }))
  }

  await call('jobs.verify', { lease: request.lease })
  const allowed = confirm()
  const prefix = `plugin:${operationDigest([pluginKey, projectKey])}:`
  const infoFor = (item: BotItem) => {
    const info = bots.store.workflow.info(item.id)
    if (!info || !info.stepKey.startsWith(prefix) || !allowed(item.botId)) {
      throw new Error('scope_denied')
    }
    return info
  }
  const describe = (item: BotItem) => {
    const { attempt, delivery } = infoFor(item)
    return {
      itemId: item.id,
      botId: item.botId,
      number: item.number,
      attempt,
      delivered: delivery.state === 'delivered' || delivery.state === 'queued',
      status:
        item.status === 'done' || item.status === 'canceled'
          ? item.status
          : item.cappedAt !== null
            ? 'capped'
            : 'working'
    }
  }
  const deliver = async (item: BotItem) => {
    const status = describe(item)
    if (status.delivered || status.status !== 'working') {
      return status
    }
    await bots.deliverWorkflowItem(item.id)
    if (!confirm()(item.botId)) {
      throw new Error('scope_denied')
    }
    return describe(bots.store.getItem(item.id) ?? item)
  }

  if (request.action === 'status' || request.action === 'resume') {
    const item = bots.store.getItem(request.itemId)
    if (!item) {
      return null
    }
    return request.action === 'status' ? describe(item) : deliver(item)
  }
  const externalKey = prefix + request.key
  if (request.action === 'find') {
    const [item] = bots.findItemsByExternalKey(externalKey)
    return item ? describe(item) : null
  }
  const { botId, title, text, attempt, lineage } = request
  if (!allowed(botId) || bots.store.getBot(botId)?.deletedAt !== null) {
    throw new Error('scope_denied')
  }
  // Keep completed attempts idempotent too. The store's unique index protects open items only.
  const item = bots.store.workflow.atomically(() => {
    const [prior] = bots.findItemsByExternalKey(externalKey)
    if (prior) {
      const info = infoFor(prior)
      if (info.attempt === attempt) {
        if (
          prior.botId !== botId ||
          prior.title !== title ||
          info.text !== text ||
          operationDigest(info.lineage) !== operationDigest(lineage)
        ) {
          throw new Error('revision_conflict')
        }
        return prior
      }
      if (attempt !== info.attempt + 1 || BOT_OPEN_ITEM_STATUSES.includes(prior.status)) {
        throw new Error('revision_conflict')
      }
    } else if (attempt !== 1) {
      throw new Error('revision_conflict')
    }
    return bots.store.workflow.open({ externalKey, botId, title, text, attempt, lineage }).item
  })
  return deliver(item)
}
