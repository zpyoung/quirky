/** What the host stores as an attempt's `actionTaken`. Clients match these texts to translate them. */
export const LOOP_ATTEMPT_ACTION = {
  completed: 'completed the loop',
  itemFinished: 'finished the queue item',
  retried: 'retried after a crash',
  continued: 'started another attempt',
  wentBack: 'went back to an earlier result',
  freshSession: 'started a fresh session',
  newApproach: 'asked for a new approach',
  agentChanged: 'changed the agent',
  raced: 'raced several attempts',
  /** Followed by the pause reason. */
  pausedPrefix: 'paused: '
} as const
