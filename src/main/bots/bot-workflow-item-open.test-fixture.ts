import type { BotRuntime } from './bot-runtime'
import type { BotStore } from './bot-store'
import type { BotWorkflowStore } from './bot-workflow-store'

/** Opens a handed-over item and delivers it, the way the plugin bot-item path does. */
export async function openAndDeliverBotItem(
  runtime: BotRuntime,
  store: BotStore,
  request: Parameters<BotWorkflowStore['open']>[0]
) {
  const { item } = store.workflow.open(request)
  const outcome = await runtime.deliverWorkflowItem(item.id)
  return { item: store.getItem(item.id) ?? item, delivered: outcome === 'delivered' }
}
