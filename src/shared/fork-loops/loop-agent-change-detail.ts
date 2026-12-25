/** Why a change of agent or session ended without its new agent, or waits. Clients translate the code. */
export const LOOP_CHANGE_DETAIL_TEXT = {
  'did-not-start': 'The new agent did not start.',
  'pause-or-stop': 'Someone asked to pause or stop the loop.',
  'session-changed': 'The old agent was restarted in the meantime.',
  'queue-changed': 'The queue moved to another item.',
  'goal-changed': "The loop's goal was edited.",
  'settings-changed': "The loop's settings were edited.",
  'files-restored': 'Files of a checkpoint were restored.',
  'reset-limit': 'No resets are left.',
  'old-agent-in-use': 'Someone was using the old agent, or it was still working.',
  'start-interrupted':
    'Quirky stopped while the new agent was starting. One unused tab may still be open.',
  interrupted: 'Quirky stopped before the old agent was replaced.',
  'agent-did-not-stop':
    "The old agent couldn't be confirmed as stopped. Unpin or close its tab, then resume the loop.",
  'loop-stopped': 'The loop was stopped.'
} as const
export type LoopChangeDetail = keyof typeof LOOP_CHANGE_DETAIL_TEXT

/** The pause of a loop whose old agent may still be running. Only a person can resume from it. */
export const AGENT_DID_NOT_STOP = 'agent-did-not-stop' satisfies LoopChangeDetail
