import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useLiaisonEnable } from './use-liaison-enable'

/** The Liaison tab while the liaison is switched off: what it does, with Turn on. Rules and decisions are kept. */
export function LiaisonOffNotice({ workstreamId }: { workstreamId: string }): React.JSX.Element {
  const { pending, enable } = useLiaisonEnable(workstreamId, 'turn-on')
  return (
    <div
      data-testid="liaison-off-notice"
      className="flex flex-col items-start gap-2 rounded-lg border border-border bg-card px-4 py-3 text-sm"
    >
      <b>
        {translate(
          'components.fork-workstreams.dashboard.offNoticeTitle',
          'The liaison is off for this workstream.'
        )}
      </b>
      <p className="text-muted-foreground">
        {translate(
          'components.fork-workstreams.dashboard.offNoticeBody',
          'Turn it on to talk to the workstream through one agent, get decisions in batches, and keep a summary on the Dashboard. Your earlier rules and decisions are kept.'
        )}
      </p>
      <Button type="button" size="sm" disabled={pending} onClick={enable}>
        {translate('components.fork-workstreams.dashboard.turnOnLiaison', 'Turn on liaison')}
      </Button>
    </div>
  )
}
