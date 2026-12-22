import type React from 'react'
import * as VisuallyHidden from 'radix-ui/visually-hidden'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'

/** Side sheet for one work item; the surface draws its own header, so the title is for screen readers. */
export function WorkItemSheet({
  open,
  title,
  description,
  onClose,
  children,
  ...content
}: Omit<React.ComponentProps<typeof SheetContent>, 'side' | 'showCloseButton' | 'title'> & {
  open: boolean
  title: string
  description: string
  onClose: () => void
}): React.JSX.Element {
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        side="right"
        showCloseButton={false}
        onOpenAutoFocus={(event) => event.preventDefault()}
        {...content}
      >
        <VisuallyHidden.Root asChild>
          <SheetTitle>{title}</SheetTitle>
        </VisuallyHidden.Root>
        <VisuallyHidden.Root asChild>
          <SheetDescription>{description}</SheetDescription>
        </VisuallyHidden.Root>
        {children}
      </SheetContent>
    </Sheet>
  )
}
