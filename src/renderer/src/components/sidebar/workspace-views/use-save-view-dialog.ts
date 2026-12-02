import { create } from 'zustand'

/** One Save view dialog for the window, opened from the Display menu and the changed-view actions. */
export const useSaveViewDialogStore = create<{
  open: boolean
  setOpen: (open: boolean) => void
}>((set) => ({ open: false, setOpen: (open) => set({ open }) }))
