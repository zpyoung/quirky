import { ChevronRight } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'

/** Settings most rubrics don't need, closed unless one of them is already in use. */
export function RubricOptionsRow({
  title,
  inUse,
  children
}: {
  title: string
  inUse: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Collapsible defaultOpen={inUse}>
      <CollapsibleTrigger variant="row" className="py-1 text-xs">
        {title}
        <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none" />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3 pt-2">{children}</CollapsibleContent>
    </Collapsible>
  )
}
