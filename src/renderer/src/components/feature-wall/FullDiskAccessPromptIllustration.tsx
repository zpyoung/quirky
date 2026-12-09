import { AppWindow } from 'lucide-react'

export function FullDiskAccessPromptIllustration({ count }: { count: number }): React.JSX.Element {
  return (
    <span aria-hidden="true" className="relative block h-12 w-14 shrink-0">
      <span className="absolute top-1 left-2 h-8 w-10 -rotate-6 rounded-md border border-border bg-muted" />
      <span className="absolute top-2 left-1 h-8 w-10 rotate-6 rounded-md border border-border bg-muted" />
      <span className="absolute top-3 left-0 flex h-8 w-10 items-center justify-center rounded-md border border-border bg-popover text-muted-foreground shadow-xs">
        <AppWindow className="size-4" />
      </span>
      <span className="absolute top-0 right-0 rounded-full border border-status-warning-border bg-status-warning-background px-1.5 text-2xs font-semibold tabular-nums text-status-warning-foreground">
        {count}
      </span>
    </span>
  )
}
