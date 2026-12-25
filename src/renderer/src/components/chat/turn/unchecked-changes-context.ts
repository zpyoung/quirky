import { createContext } from 'react'

/** The row of the chat's newest changes when no checklist was ever published for the chat. */
export const UncheckedChangesContext = createContext<string | null>(null)
