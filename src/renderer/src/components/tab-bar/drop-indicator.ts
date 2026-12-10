export type DropIndicator = 'left' | 'right' | null

export function getDropIndicatorClasses(dropIndicator: DropIndicator): string {
  if (dropIndicator === 'left') {
    return "before:pointer-events-none before:absolute before:inset-y-1 before:-left-0.5 before:w-0.5 before:rounded-full before:bg-primary before:z-20 before:content-['']"
  }
  if (dropIndicator === 'right') {
    return "after:pointer-events-none after:absolute after:inset-y-1 after:-right-0.5 after:w-0.5 after:rounded-full after:bg-primary after:z-20 after:content-['']"
  }
  return ''
}

const TAB_PILL_CLASSES =
  'workspace-tab-pill group relative flex h-full items-center rounded-md px-2 text-xs cursor-pointer select-none outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring'

export function getTabRootStateClasses(isActive: boolean): string {
  return `${TAB_PILL_CLASSES} ${
    isActive
      ? 'bg-muted text-foreground'
      : 'bg-card text-muted-foreground hover:bg-accent hover:text-accent-foreground'
  }`
}
