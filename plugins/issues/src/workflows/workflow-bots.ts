import type { BotItemStatus, Context, Lease } from '@quirky/plugin-sdk'
import { digest } from '../profile.mjs'
import type { StartWorkLauncher, WorkStatus } from './workflow-launch-ports'
import type { StepResource } from './workflow-run-types'

function itemId(resource: StepResource) {
  if (resource.kind !== 'bot-item') {
    throw new Error('Expected a bot item')
  }
  return resource.itemId
}

function statusOf(item: BotItemStatus): WorkStatus {
  switch (item.status) {
    case 'done':
      return { state: 'done', prUrl: null }
    case 'canceled':
      return { state: 'failed', reason: 'The bot item was canceled' }
    case 'capped':
      return { state: 'failed', reason: 'The bot hit its cap' }
    case 'working':
      return { state: 'running', attention: null }
  }
}

export function botLauncher(
  api: Context['botItems'],
  bots: { id: string; name: string }[],
  projectKey: string,
  lease: Lease | undefined,
  check: () => Promise<void>
): StartWorkLauncher {
  const resourceOf = (item: BotItemStatus): StepResource => {
    const bot = bots.find((b) => b.id === item.botId)
    if (!bot) {
      throw new Error('scope_denied')
    }
    return {
      kind: 'bot-item',
      botId: item.botId,
      itemId: item.itemId,
      label: `${bot.name} · item #${item.number}`
    }
  }
  async function job() {
    if (!lease) {
      throw new Error('scope_denied')
    }
    await check()
    return { projectKey, lease }
  }
  return {
    async find(stepKey) {
      const item = await api.execute({ ...(await job()), action: 'find', key: digest(stepKey) })
      await check()
      if (!item) {
        return { state: 'none' }
      }
      const resource = resourceOf(item)
      const attempt = item.attempt
      const status = statusOf(item)
      if (status.state !== 'running') {
        return { state: 'ended', resource, attempt, status }
      }
      return { state: item.delivered ? 'live' : 'incomplete', resource, attempt }
    },
    async launch(plan, origin, issue, intent) {
      if (
        issue.projectKey !== projectKey ||
        !plan.botId ||
        !bots.some((bot) => bot.id === plan.botId)
      ) {
        return { status: 'refused', code: 'bot_unavailable', reason: 'The bot is not available' }
      }
      const text = [`Issue ${issue.id}: ${issue.title}`, issue.description.trim()]
        .filter(Boolean)
        .join('\n\n')
      if (text.length > 65536 || intent.title.length > 512) {
        return {
          status: 'refused',
          code: 'payload_too_large',
          reason: 'The handoff exceeds the bot item limit'
        }
      }
      const item = await api.execute({
        ...(await job()),
        action: 'send',
        key: digest(origin.stepKey),
        attempt: origin.attempt,
        lineage: origin.lineage,
        botId: plan.botId,
        title: intent.title,
        text
      })
      await check()
      if (
        !item ||
        item.botId !== plan.botId ||
        item.attempt !== origin.attempt ||
        !item.delivered
      ) {
        throw new Error('outcome_unknown')
      }
      return { status: 'started', resource: resourceOf(item) }
    },
    async resume(resource, plan, origin) {
      const item = await api.execute({
        ...(await job()),
        action: 'resume',
        itemId: itemId(resource)
      })
      await check()
      if (
        !item ||
        item.itemId !== itemId(resource) ||
        item.botId !== plan.botId ||
        item.attempt !== origin.attempt ||
        !item.delivered
      ) {
        throw new Error('outcome_unknown')
      }
      return { status: 'started', resource: resourceOf(item) }
    },
    async status(resource) {
      const item = await api.execute({
        ...(await job()),
        action: 'status',
        itemId: itemId(resource)
      })
      await check()
      return item ? statusOf(item) : { state: 'gone' }
    },
    describe(resource) {
      return { label: resource.label, stop: { kind: 'bot-item', id: itemId(resource) } }
    }
  }
}
