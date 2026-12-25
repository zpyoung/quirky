import type React from 'react'
import { BookmarkPlus } from 'lucide-react'
import { HeaderIconButton } from '@/components/header-icon-button'
import { offerCapture, useCaptureReviewers, type CaptureReviewer } from '@/lib/plugin-capture-offer'
import type { CaptureOffer } from '../../../../shared/plugins/capture-draft'

/** One button for each plugin that can save this. Nothing is read until the user presses it. */
export function CaptureButtons({
  reviewers,
  size,
  offer
}: {
  reviewers: readonly CaptureReviewer[]
  size?: 'icon-xs' | 'icon-sm'
  offer: (button: HTMLElement) => CaptureOffer
}): React.JSX.Element {
  return (
    <>
      {reviewers.map((reviewer) => (
        <HeaderIconButton
          key={reviewer.pluginKey}
          label={reviewer.title}
          {...(size ? { size } : {})}
          // Pressing it would otherwise clear the text the user just selected.
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => offerCapture(reviewer, offer(event.currentTarget))}
        >
          <BookmarkPlus aria-hidden="true" />
        </HeaderIconButton>
      ))}
    </>
  )
}

/** Saves the address of an issue, a pull request or another page Quirky shows itself. */
export function CapturePageButtons({
  url,
  title
}: {
  url: string
  title: string
}): React.JSX.Element {
  return (
    <CaptureButtons
      reviewers={useCaptureReviewers()}
      offer={() => ({ title, source: { kind: 'page', url } })}
    />
  )
}
