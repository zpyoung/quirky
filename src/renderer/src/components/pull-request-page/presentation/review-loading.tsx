import { translate } from '@/i18n/i18n'

const LOADING_LABELS = {
  description: () => translate('reviewLayout.loadingDescription', 'Loading description'),
  comments: () => translate('reviewLayout.loadingConversation', 'Loading conversation'),
  files: () => translate('reviewLayout.loadingFiles', 'Loading changed files'),
  checks: () => translate('reviewLayout.loadingChecks', 'Loading checks')
}

const bar = 'rounded-sm bg-muted motion-safe:animate-pulse'

export function ReviewLoading({ section }: { section: keyof typeof LOADING_LABELS }) {
  return (
    <div role="status" aria-label={LOADING_LABELS[section]()}>
      <div aria-hidden="true">
        {section === 'description' ? (
          <div className="space-y-2">
            <div className={`${bar} h-3 w-4/5`} />
            <div className={`${bar} h-3 w-2/3`} />
            <div className={`${bar} h-3 w-1/2`} />
          </div>
        ) : section === 'files' ? (
          <>
            <div className="flex items-center justify-between border-b border-border px-3 py-2">
              <div className={`${bar} h-5 w-28`} />
              <div className={`${bar} h-5 w-36`} />
            </div>
            <div className="space-y-3 p-3">
              {[0, 1, 2].map((row) => (
                <div key={row} className="overflow-hidden rounded-md border border-border">
                  <div className="border-b border-border bg-card px-3 py-2">
                    <div className={`${bar} h-3 w-1/3`} />
                  </div>
                  <div className="space-y-2 px-3 py-3">
                    <div className={`${bar} h-3 w-3/5`} />
                    <div className={`${bar} h-3 w-4/5`} />
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className={section === 'checks' ? 'divide-y divide-border px-3' : 'space-y-3'}>
            {[0, 1, 2].map((row) => (
              <div
                key={row}
                className={
                  section === 'checks'
                    ? 'flex items-center gap-2 py-2.5'
                    : 'flex items-start gap-2 rounded-md border border-border bg-card p-3'
                }
              >
                <div className={`${bar} size-4 shrink-0 rounded-full`} />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <div className={`${bar} h-3 w-2/5`} />
                  {section === 'comments' && <div className={`${bar} h-3 w-4/5`} />}
                </div>
                {section === 'checks' && <div className={`${bar} h-3 w-14`} />}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
