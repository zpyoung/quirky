import { createContext, useContext } from 'react'

const RailPageModeContext = createContext(false)

export const RailPageModeProvider = RailPageModeContext.Provider

export function useRailPageMode(): boolean {
  return useContext(RailPageModeContext)
}
