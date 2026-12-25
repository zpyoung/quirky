import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { translate } from '@/i18n/i18n'
import type { LoopHost } from '../loop-host'
import type { LoopHostApi } from '../loop-host-api'
import { useLoopHostRead } from './use-loop-host-read'

/** A section that asks the host for its content only while it is open. */
export function LoopReadSection<T>({
  title,
  host,
  version,
  defaultOpen = false,
  read,
  children
}: {
  title: string
  host: LoopHost
  /** Changes when the content may have, so an open section reads again. */
  version: string
  /** Whether it is open until the person opens or closes it. */
  defaultOpen?: boolean
  read: (api: LoopHostApi) => Promise<T>
  children: (data: T) => React.ReactNode
}): React.JSX.Element {
  const [userOpen, setUserOpen] = useState<boolean | null>(null)
  const open = userOpen ?? defaultOpen
  const { status, data } = useLoopHostRead(host, open ? version : null, read)
  return (
    <Collapsible open={open} onOpenChange={setUserOpen}>
      <CollapsibleTrigger variant="row" className="py-1 text-xs">
        {title}
        <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2 pt-1">
        {status === 'failed' ? (
          <p role="alert" className="text-xs text-destructive">
            {translate('fork.loops.adaptive.read.failed', 'Could not load this from the host.')}
          </p>
        ) : null}
        {data === null ? (
          status === 'loading' ? (
            <p role="status" className="text-xs text-muted-foreground">
              {translate('fork.loops.adaptive.read.loading', 'Loading…')}
            </p>
          ) : null
        ) : (
          children(data)
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}
