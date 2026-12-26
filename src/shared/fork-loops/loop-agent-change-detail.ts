/** Why a change of agent or session ended without its new agent, or waits. Clients translate the code. */
export const LOOP_CHANGE_DETAIL_TEXT = {
  'did-not-start': "The new agent didn't start.",
  'pause-or-stop': 'Someone asked to pause or stop the loop.',
  'session-changed': 'The old agent was restarted in the meantime.',
  'queue-changed': 'The queue moved to another item.',
  'goal-changed': "The loop's goal was edited.",
  'settings-changed': "The loop's settings were edited.",
  'files-restored': 'Files of an earlier result were restored.',
  'reset-limit': 'No fresh starts were left.',
  'old-agent-in-use': 'Someone was using the old agent, or it was still working.',
  'start-interrupted':
    'Quirky stopped while the new agent was starting. One unused tab may still be open.',
  interrupted: 'Quirky stopped before the old agent was replaced.',
  'agent-did-not-stop':
    "Quirky couldn't confirm that the old agent stopped. Unpin or close its tab, then resume.",
  'loop-stopped': 'The loop was stopped.'
} as const
export type LoopChangeDetail = keyof typeof LOOP_CHANGE_DETAIL_TEXT

/** The pause of a loop that went back to its own agent, which then didn't start. */
export const OWN_AGENT_DID_NOT_START = 'own-agent-did-not-start'

/** The pause of a loop whose old agent may still be running. Only a person can resume from it. */
export const AGENT_DID_NOT_STOP = 'agent-did-not-stop' satisfies LoopChangeDetail
