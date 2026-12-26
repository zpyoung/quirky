import { translate } from '@/i18n/i18n'
import { raceWorkerShare } from '../../../../shared/fork-loops/loop-budget-terms'
import { formatMicros } from '../../../../shared/fork-loops/loop-dollars'
import type { LoopConfig } from '../../../../shared/fork-loops/loop-types'
import { formatLoopDuration } from '../loop-duration-text'

/** What one race sets aside, whether or not it uses all of it. */
export function RaceBudgetLine({
  config
}: {
  config: Pick<LoopConfig, 'adaptive' | 'race'> | null
}): React.JSX.Element | null {
  if (!config?.race) {
    return null
  }
  const { costMicros, activeMs } = raceWorkerShare(config, config.race)
  const values = {
    n: config.race.approaches.length,
    time: formatLoopDuration(activeMs)
  }
  return (
    <p className="text-xs text-muted-foreground">
      {costMicros === null
        ? translate(
            'fork.loops.adaptive.races.holdsTime',
            'Holds {{n}} × {{time}}, checks included. Uses {{n}} iterations.',
            values
          )
        : translate(
            'fork.loops.adaptive.races.holds',
            'Holds {{n}} × {{cost}} and {{n}} × {{time}}, checks included. Uses {{n}} iterations. An agent can go over its cost share before Quirky sees it.',
            { ...values, cost: formatMicros(costMicros) }
          )}
    </p>
  )
}
