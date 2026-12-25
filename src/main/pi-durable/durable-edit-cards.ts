import type { AgentSessionPromptResponse } from '../../shared/agent-session-question-answer'
import type { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import {
  AgentSessionPromptAnswerRejectedError,
  AgentSessionPromptUnavailableError
} from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import type { ProviderTimelineRequestBody } from '../native-chat/agent-session-timeline/provider-timeline-event'
import type { PiDurableUnprovenEdit } from './durable-worker-protocol'

const requestKey = (taskId: string): string => `unproven-edit:${taskId}`

const card = (operation: string): ProviderTimelineRequestBody => ({
  kind: 'approval',
  title: 'Was this edit applied?',
  detail: `The worker was killed during the edit "${operation}" and cannot tell whether it took effect. It will not repeat it. Check the file, then say what you found. Every later edit waits for your answer.`,
  options: [
    { id: 'applied', label: 'It was applied', intent: 'allow_once' },
    { id: 'not-applied', label: 'It was not applied', intent: 'reject_once' }
  ],
  resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
})

/** One card for each edit whose outcome nobody can prove. Only a person can settle one. */
export class PiDurableEditCards {
  private edits: PiDurableUnprovenEdit[] = []
  private readonly claimed = new Set<string>()

  constructor(
    private readonly lane: JsonlRpcTimelineLane,
    private readonly settle: (edit: { taskId: string; wasApplied: boolean }) => Promise<unknown>
  ) {}

  receive(edits: PiDurableUnprovenEdit[]): void {
    const open = new Set(edits.map(({ taskId }) => taskId))
    this.lane.apply(
      this.edits
        .filter(({ taskId }) => !open.has(taskId))
        .map(({ taskId }) => ({ type: 'request.withdrawn', request: requestKey(taskId) }))
    )
    this.edits = edits
    this.ask()
  }

  /** Asks again about an edit whose card was dismissed or went with a Stop: it still holds up every
   *  later one. A card still waiting is left as it is. */
  ask(): void {
    this.lane.apply(
      this.edits
        .filter(({ taskId }) => !this.claimed.has(taskId))
        .map(({ taskId, operation }) => ({
          type: 'request.open',
          request: requestKey(taskId),
          body: card(operation)
        }))
    )
  }

  async respond(
    itemId: string,
    response: AgentSessionPromptResponse | null,
    commit: () => Promise<void>
  ): Promise<void> {
    const edit = this.edits.find(({ taskId }) => this.lane.isRequestRow(itemId, requestKey(taskId)))
    if (!edit || this.claimed.has(edit.taskId)) {
      throw new AgentSessionPromptUnavailableError(itemId)
    }
    const { taskId } = edit
    const answer = response?.kind === 'option' ? response.optionId : null
    if (response && answer !== 'applied' && answer !== 'not-applied') {
      throw new AgentSessionPromptAnswerRejectedError('Say whether the edit was applied')
    }
    this.claimed.add(taskId)
    try {
      await commit()
      if (answer) {
        await this.settle({ taskId, wasApplied: answer === 'applied' })
      }
    } finally {
      this.claimed.delete(taskId)
    }
  }
}
