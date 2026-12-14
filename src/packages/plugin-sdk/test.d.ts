import type { Context, Plugin, Completion } from './worker.js'
type Publisher = {
  panels: { publish(topic: string, data: unknown): Promise<{ delivered: number }> }
}
import type { ChatInput, ChatTransition } from './chat.js'
export declare function preparePlugin(
  plugin: Plugin,
  commands: readonly string[],
  events?: readonly ('agent.session.completed' | 'pipeline.run.changed')[],
  workflows?: readonly string[]
): Promise<{
  (id: string, context: Context, input?: unknown): Promise<unknown>
  transition(id: string, input: ChatInput): Promise<ChatTransition>
  emit(
    event: 'pipeline.run.changed',
    context: Publisher,
    payload: { runId: string; revision: string }
  ): Promise<void>
  emit(
    event: 'agent.session.completed',
    context: Publisher & Pick<Context, 'records' | 'jobs'>,
    payload: Completion
  ): Promise<void>
}>
