import { useMemo, type ReactNode } from 'react'
import { ChatTaskRosterContext, type ChatTaskRosterEnv } from '../chat-task-roster'

/** Provide a roster for tests that only read task state. */
export function StaticTaskRoster({
  roster,
  children
}: {
  roster: ChatTaskRosterEnv['roster']
  children: ReactNode
}) {
  const env = useMemo(() => ({ roster, select: () => {} }), [roster])
  return <ChatTaskRosterContext.Provider value={env}>{children}</ChatTaskRosterContext.Provider>
}
