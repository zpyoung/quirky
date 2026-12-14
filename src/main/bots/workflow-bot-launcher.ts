import { BOT_OPEN_ITEM_STATUSES, type BotItem } from '../../shared/bots/bot-types'
import type { IssueRecord } from '../../shared/issues/issue-types'
import type { StepResource } from '../../shared/issues/workflows/workflow-run-types'
import type {
  FoundWork,
  StartWorkLauncher,
  WorkStatus
} from '../issues/workflows/workflow-launch-ports'
import type { BotRuntime } from './bot-runtime'

type BotItemResource = Extract<StepResource, { kind: 'bot-item' }>

function requireBotItem(resource: StepResource): BotItemResource {
  if (resource.kind !== 'bot-item') {
    throw new Error('This step did not hand its work to a bot.')
  }
  return resource
}

function workStatusOf(item: BotItem): WorkStatus {
  if (item.status === 'done') {
    return { state: 'done', prUrl: null }
  }
  if (item.status === 'canceled') {
    return { state: 'failed', reason: item.closeNote ?? 'the item was canceled' }
  }
  if (item.cappedAt !== null) {
    return { state: 'failed', reason: 'the bot hit its cap' }
  }
  return { state: 'running', attention: null }
}

function promptFor(issue: IssueRecord): string {
  const description = issue.description.trim()
  return [`Issue ${issue.id}: ${issue.title}`, description].filter(Boolean).join('\n\n')
}

/**
 * Hands work to a bot as a host-opened item keyed by the step. The item is always delivered in a
 * new chat, and the unique key makes a repeated launch return the same item.
 */
export function createBotWorkflowLauncher(bots: BotRuntime): StartWorkLauncher {
  const resourceOf = (item: BotItem): BotItemResource => ({
    kind: 'bot-item',
    botId: item.botId,
    itemId: item.id,
    label: `${bots.store.getBot(item.botId)?.name ?? 'Bot'} · item #${item.number}`
  })
  return {
    async find(stepKey): Promise<FoundWork> {
      try {
        const [item] = bots.findItemsByExternalKey(stepKey)
        const info = item ? bots.store.workflow.info(item.id) : null
        if (!item) {
          return { state: 'none' }
        }
        if (!info) {
          return { state: 'unknown', reason: 'Cannot verify prior bot delivery.' }
        }
        const resource = resourceOf(item)
        if (!BOT_OPEN_ITEM_STATUSES.includes(item.status)) {
          return { state: 'ended', resource, attempt: info.attempt, status: workStatusOf(item) }
        }
        const delivered = info.delivery.state === 'delivered' || info.delivery.state === 'queued'
        return { state: delivered ? 'live' : 'incomplete', resource, attempt: info.attempt }
      } catch (error) {
        return { state: 'unknown', reason: error instanceof Error ? error.message : String(error) }
      }
    },

    async launch(plan, origin, issue, intent) {
      const bot = plan.botId ? bots.store.getBot(plan.botId) : null
      if (!bot || bot.deletedAt !== null) {
        return { status: 'refused', code: 'bot_unavailable', reason: 'The bot is not available' }
      }
      const { item } = await bots.openItemForWorkflow({
        botId: bot.id,
        title: intent.title,
        text: promptFor(issue),
        externalKey: origin.stepKey,
        attempt: origin.attempt,
        lineage: origin.lineage
      })
      return { status: 'started', resource: resourceOf(item) }
    },

    async resume(resource) {
      const { itemId } = requireBotItem(resource)
      await bots.deliverWorkflowItem(itemId)
      return { status: 'started', resource }
    },

    async status(resource) {
      const item = bots.store.getItem(requireBotItem(resource).itemId)
      return item ? workStatusOf(item) : { state: 'gone' }
    },

    describe(resource) {
      return {
        label: resource.label,
        stop: { kind: 'bot-item', id: requireBotItem(resource).itemId }
      }
    }
  }
}
