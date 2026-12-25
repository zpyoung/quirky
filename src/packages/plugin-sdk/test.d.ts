import type { Context, Plugin, Completion, PullRequestObservation } from './worker.js'
type Publisher = {
  panels: { publish(topic: string, data: unknown): Promise<{ delivered: number }> }
}
import type { ChatInput, ChatTransition } from './chat.js'
export declare function preparePlugin(
  plugin: Plugin,
  commands: readonly string[],
  events?: readonly ('agent.session.completed' | 'pullRequest.observed')[],
  workflows?: readonly string[]
): Promise<{
  (id: string, context: Context, input?: unknown): Promise<unknown>
  transition(id: string, input: ChatInput): Promise<ChatTransition>
  emit(
    event: 'agent.session.completed',
    context: Publisher & Pick<Context, 'records' | 'jobs'>,
    payload: Completion
  ): Promise<void>
  emit(
    event: 'pullRequest.observed',
    context: Pick<Context, 'projects' | 'profile'>,
    payload: PullRequestObservation
  ): Promise<void>
}>
