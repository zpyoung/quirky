import { createContext, useContext } from 'react'
import type { RouteHandoff } from '../src/navigation/route-handoff'

export const StoryRouteHandoffContext = createContext<Pick<RouteHandoff, 'replace'> | null>(null)

export function useRouteHandoff(): Pick<RouteHandoff, 'replace'> {
  const handoff = useContext(StoryRouteHandoffContext)
  if (!handoff) {
    throw new Error('A shell story must provide its fixture navigation.')
  }
  return handoff
}
