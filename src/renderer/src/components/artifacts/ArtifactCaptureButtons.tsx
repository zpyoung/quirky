import { BookmarkPlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { offerCapture, useCaptureReviewers } from '@/lib/plugin-capture-offer'
import type { LocalArtifact } from '../../../../shared/local-artifacts'

export function ArtifactCaptureButtons({
  artifact: { entry, name, revision }
}: {
  artifact: LocalArtifact
}): React.JSX.Element {
  const reviewers = useCaptureReviewers()
  return (
    <>
      {reviewers.map((reviewer) => (
        <Button
          key={reviewer.pluginKey}
          type="button"
          variant="outline"
          size="xs"
          onClick={() =>
            offerCapture(reviewer, {
              title: name,
              source: { kind: 'artifact', entry, revision }
            })
          }
        >
          <BookmarkPlus aria-hidden="true" />
          {reviewer.title}
        </Button>
      ))}
    </>
  )
}
