import type { LoopAction } from '../../shared/fork-loops/loop-decision'
import type { LoopDriverDeps } from './loop-driver-types'
import { readAgentActivity, type AgentActivity } from './loop-pane-activity'

/** Shows the loop as needing the user while a dialog in its pane holds back a due iteration. */
export class LoopPromptHold {
  private activity: AgentActivity = 'idle'
  private held = false

  constructor(
    private readonly enterNeedsYou: () => void,
    private readonly leaveNeedsYou: () => void
  ) {}

  /** Reads the agent for the next decision; `sync` judges that decision against this reading. */
  read(
    deps: Pick<LoopDriverDeps, 'runtime' | 'inputAttribution'>,
    paneKey: string | null
  ): AgentActivity {
    this.activity = readAgentActivity(deps, paneKey)
    return this.activity
  }

  sync(action: LoopAction): void {
    const reason = action.kind === 'wait' ? action.reason : action.kind
    const held =
      this.activity === 'awaiting-user' &&
      // typing may be the answer and a sample is taken beside the dialog: neither starts nor ends it
      (reason === 'agent-busy' || (this.held && (reason === 'user-typing' || reason === 'observe')))
    if (held && !this.held) {
      this.enterNeedsYou()
    } else if (!held && this.held && action.kind !== 'pause' && action.kind !== 'complete') {
      this.leaveNeedsYou()
    }
    this.held = held
  }
}
