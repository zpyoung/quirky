import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import type { WorkstreamStageSummary } from '@/fork-workstreams/workstream-selectors'
import { translate } from '@/i18n/i18n'
import {
  type FixPacketRecord,
  type LedgerEntry,
  type LensRoundLensStatus,
  type LensRoundRecord,
  type LensSpec,
  type Severity,
  type TaskStatus
} from '../../../../shared/fork-workstreams/pipeline-stage-kinds-types'
import {
  effectiveSeverity,
  fixedFindingRounds,
  openAccepted,
  severityRank
} from '../../../../shared/fork-workstreams/rulings-ledger-state'

const K = 'components.fork-workstreams.pipelines.stageSheet'

type Tone = 'working' | 'done' | 'failed' | 'idle'

const TONE_DOT: Record<Tone, string> = {
  working: 'bg-agent-working',
  done: 'bg-agent-done',
  failed: 'bg-agent-failed',
  idle: 'bg-muted-foreground'
}

const shortSha = (sha: string): string => sha.slice(0, 7)

function lensStatusLabel(status: LensRoundLensStatus): string {
  switch (status) {
    case 'running':
      return translate(`${K}.rvLensRunning`, 'running')
    case 'reported':
      return translate(`${K}.rvLensReported`, 'reported')
    case 'blocked':
      return translate(`${K}.rvLensBlocked`, 'blocked')
  }
}

function lensTone(status: LensRoundLensStatus): Tone {
  return status === 'reported' ? 'done' : status === 'blocked' ? 'failed' : 'working'
}

function packetStatusLabel(status: TaskStatus): string {
  switch (status) {
    case 'pending':
      return translate(`${K}.tgStatusPending`, 'pending')
    case 'running':
      return translate(`${K}.tgStatusRunning`, 'running')
    case 'accepted':
      return translate(`${K}.tgStatusAccepted`, 'accepted')
    case 'merged':
      return translate(`${K}.tgStatusMerged`, 'merged')
    case 'superseded':
      return translate(`${K}.tgStatusSuperseded`, 'superseded')
    case 'stopped':
      return translate(`${K}.tgStatusStopped`, 'stopped')
    case 'dropped':
      return translate(`${K}.tgStatusDropped`, 'dropped')
  }
}

function packetTone(status: TaskStatus): Tone {
  return status === 'running'
    ? 'working'
    : status === 'accepted' || status === 'merged'
      ? 'done'
      : status === 'stopped'
        ? 'failed'
        : 'idle'
}

/** The desktop bridge's veto call, or null while the running build does not expose it. */
function resolveStageVeto(): ((params: { id: string; findingId: string }) => unknown) | null {
  const bridge: unknown = window.api?.workstreams
  if (typeof bridge !== 'object' || bridge === null || !('stageVeto' in bridge)) {
    return null
  }
  const veto = bridge.stageVeto
  return typeof veto === 'function' ? (params) => Reflect.apply(veto, bridge, [params]) : null
}

type VetoOutcome = { kind: 'sent' | 'unavailable' | 'failed'; findingId: string }

function vetoMessage({ kind, findingId }: VetoOutcome): string {
  switch (kind) {
    case 'sent':
      return translate(`${K}.rvVetoSent`, 'Veto sent for {{id}}.', { id: findingId })
    case 'unavailable':
      return translate(`${K}.rvVetoUnavailable`, "Veto isn't available in this build.")
    case 'failed':
      return translate(`${K}.rvVetoFailed`, 'Veto failed for {{id}}.', { id: findingId })
  }
}

function countOpenAtThreshold(
  entries: LedgerEntry[],
  stageId: string,
  rounds: LensRoundRecord[],
  threshold: Severity
): number {
  const limit = severityRank(threshold)
  return openAccepted(entries, stageId, fixedFindingRounds(rounds)).filter(
    (entry) => severityRank(effectiveSeverity(entry)) <= limit
  ).length
}

function SeverityCell({ entry }: { entry: LedgerEntry }): React.JSX.Element {
  const effective = effectiveSeverity(entry)
  return effective === entry.finding.severity ? (
    <span>{entry.finding.severity}</span>
  ) : (
    <span data-testid={`finding-effective-${entry.finding.id}`}>
      {entry.finding.severity} → <Badge variant="outline">{effective}</Badge>
    </span>
  )
}

function rulingLabel(entry: LedgerEntry): string {
  if (entry.vetoedAt) {
    return translate(`${K}.rvVetoed`, 'vetoed')
  }
  if (!entry.ruling) {
    return translate(`${K}.rvUnruled`, 'awaiting ruling')
  }
  return entry.ruling.decision === 'accept'
    ? translate(`${K}.rvAccepted`, 'accepted')
    : translate(`${K}.rvRejected`, 'rejected')
}

function DigestRow({
  entry,
  lensName,
  onVeto
}: {
  entry: LedgerEntry
  lensName: string
  onVeto: (findingId: string) => void
}): React.JSX.Element {
  const id = entry.finding.id
  return (
    <tr data-testid={`finding-row-${id}`} className="align-top">
      <td className="py-1.5 pr-2 font-mono text-foreground">{id}</td>
      <td className="py-1.5 pr-2">{lensName}</td>
      <td className="py-1.5 pr-2">
        <SeverityCell entry={entry} />
      </td>
      <td className="py-1.5 pr-2">{rulingLabel(entry)}</td>
      <td className="py-1.5 pr-2 text-muted-foreground">{entry.ruling?.reason ?? ''}</td>
      <td className="py-1.5">
        {entry.ruling && !entry.vetoedAt ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid={`finding-veto-${id}`}
            onClick={() => onVeto(id)}
          >
            {translate(`${K}.rvVeto`, 'Veto')}
          </Button>
        ) : null}
      </td>
    </tr>
  )
}

function FixPacketRows({ packets }: { packets: FixPacketRecord[] }): React.JSX.Element {
  return (
    <div data-testid="review-fix-packets" className="divide-y divide-border">
      {packets.map((packet) => (
        <div key={packet.id} className="space-y-1 py-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono font-medium text-foreground">{packet.id}</span>
            <Badge variant="outline">
              <span
                aria-hidden="true"
                className={`size-1.5 rounded-full ${TONE_DOT[packetTone(packet.record.status)]}`}
              />
              {packetStatusLabel(packet.record.status)}
            </Badge>
          </div>
          <div className="flex flex-wrap gap-x-2 text-muted-foreground">
            <span>
              {translate(`${K}.rvPacketFindings`, 'findings {{ids}}', {
                ids: packet.findingIds.join(', ')
              })}
            </span>
            <span className="font-mono">{packet.scopeFiles.join(', ')}</span>
          </div>
        </div>
      ))}
    </div>
  )
}

function lensNameFor(lenses: LensSpec[], lensId: string): string {
  const lens = lenses.find((candidate) => candidate.id === lensId)
  return lens ? `${lens.name} (${lens.idPrefix})` : lensId
}

function RoundHeader({
  round,
  roundCap,
  threshold,
  dismissedCarried
}: {
  round: LensRoundRecord
  roundCap: number
  threshold: Severity
  dismissedCarried: number
}): React.JSX.Element {
  return (
    <div data-testid="review-round-header" className="space-y-0.5">
      <div className="font-medium text-foreground">
        {translate(`${K}.rvRoundHeader`, 'Round {{round}} of {{cap}} · threshold {{threshold}}', {
          round: round.round,
          cap: roundCap,
          threshold
        })}
      </div>
      {round.mode === 'closure' ? (
        <div className="text-muted-foreground">
          {translate(`${K}.rvClosureRange`, 'Closure range {{base}}..{{head}}', {
            base: shortSha(round.rangeBase),
            head: shortSha(round.rangeHead)
          })}
        </div>
      ) : null}
      <div className="text-muted-foreground">
        {translate(`${K}.rvDismissedCarried`, 'Dismissed findings carried: {{total}}', {
          total: dismissedCarried
        })}
      </div>
    </div>
  )
}

const NO_LEDGER_ENTRIES: LedgerEntry[] = []

/** Review round progress for a stage detail sheet: lens status, findings digest with rulings, fix packets. */
export function StageReviewRoundCard({
  summary,
  workstreamId,
  ledger = NO_LEDGER_ENTRIES
}: {
  summary: WorkstreamStageSummary
  workstreamId?: string
  ledger?: LedgerEntry[]
}): React.JSX.Element | null {
  const [vetoOutcome, setVetoOutcome] = useState<VetoOutcome | null>(null)
  const review = summary.state.review
  if (!review) {
    return null
  }
  const config = summary.stage.review
  const lenses = config?.lenses ?? []
  const threshold = config?.threshold ?? 'HIGH'
  const roundCap = config?.roundCap ?? review.rounds.length
  const round = review.rounds.at(-1) ?? null
  const lensStates = round ? Object.entries(round.lenses) : []
  const anyBlocked = lensStates.some(([, lens]) => lens.status === 'blocked')
  const open = countOpenAtThreshold(ledger, summary.stage.id, review.rounds, threshold)
  const passed = summary.state.status === 'passed'
  const dismissedCarried = ledger.filter(
    (entry) =>
      entry.ruling?.decision === 'reject' && round !== null && entry.firstRound < round.round
  ).length
  const veto = (findingId: string): void => {
    const call = resolveStageVeto()
    if (!call || !workstreamId) {
      setVetoOutcome({ kind: 'unavailable', findingId })
      return
    }
    void (async () => {
      try {
        await call({ id: workstreamId, findingId })
        setVetoOutcome({ kind: 'sent', findingId })
      } catch {
        setVetoOutcome({ kind: 'failed', findingId })
      }
    })()
  }
  return (
    <Card data-testid="stage-review-round">
      <CardHeader>
        <CardTitle>{translate(`${K}.rvTitle`, 'Review round')}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="space-y-2 text-xs">
          {round ? (
            <RoundHeader
              round={round}
              roundCap={roundCap}
              threshold={threshold}
              dismissedCarried={dismissedCarried}
            />
          ) : null}
          {lensStates.length > 0 ? (
            <div data-testid="review-lens-status" className="divide-y divide-border">
              {lensStates.map(([lensId, lens]) => (
                <div key={lensId} className="flex items-center justify-between gap-2 py-1.5">
                  <span className="text-foreground">{lensNameFor(lenses, lensId)}</span>
                  <span className="flex items-center gap-1.5">
                    {lens.relaunches > 0 ? (
                      <span className="text-muted-foreground">
                        {translate(`${K}.rvRelaunches`, 'relaunched {{times}}', {
                          times: lens.relaunches
                        })}
                      </span>
                    ) : null}
                    <Badge variant="outline">
                      <span
                        aria-hidden="true"
                        className={`size-1.5 rounded-full ${TONE_DOT[lensTone(lens.status)]}`}
                      />
                      {lensStatusLabel(lens.status)}
                    </Badge>
                  </span>
                </div>
              ))}
            </div>
          ) : null}
          {anyBlocked ? (
            <div
              role="status"
              data-testid="review-blocked-banner"
              className="rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-status-warning-foreground"
            >
              {translate(
                `${K}.rvBlocked`,
                "A lens is blocked. A verdict that didn't arrive never counts as a pass."
              )}
            </div>
          ) : null}
          {round && round.round >= roundCap && open > 0 ? (
            <div
              role="status"
              data-testid="review-cap-banner"
              className="rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-status-warning-foreground"
            >
              {translate(
                `${K}.rvAtCap`,
                'Round cap reached with {{open}} open findings at or above {{threshold}}.',
                { open, threshold }
              )}
            </div>
          ) : null}
          {ledger.length > 0 ? (
            <table data-testid="review-digest" className="w-full text-left">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="pr-2 font-medium">{translate(`${K}.rvColId`, 'ID')}</th>
                  <th className="pr-2 font-medium">{translate(`${K}.rvColLens`, 'Lens')}</th>
                  <th className="pr-2 font-medium">
                    {translate(`${K}.rvColSeverity`, 'Severity')}
                  </th>
                  <th className="pr-2 font-medium">{translate(`${K}.rvColRuling`, 'Ruling')}</th>
                  <th className="pr-2 font-medium">{translate(`${K}.rvColReason`, 'Reason')}</th>
                  <th />
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {ledger.map((entry) => (
                  <DigestRow
                    key={entry.finding.id}
                    entry={entry}
                    lensName={lensNameFor(lenses, entry.finding.lensId)}
                    onVeto={veto}
                  />
                ))}
              </tbody>
            </table>
          ) : null}
          {vetoOutcome ? (
            <p data-testid={`review-veto-${vetoOutcome.kind}`} className="text-muted-foreground">
              {vetoMessage(vetoOutcome)}
            </p>
          ) : null}
          {round && round.fixPackets.length > 0 ? (
            <FixPacketRows packets={round.fixPackets} />
          ) : null}
          {passed ? (
            <p data-testid="review-clean-summary" className="text-foreground">
              {translate(`${K}.rvClean`, 'Clean: no open findings at or above {{threshold}}.', {
                threshold
              })}
            </p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  )
}
