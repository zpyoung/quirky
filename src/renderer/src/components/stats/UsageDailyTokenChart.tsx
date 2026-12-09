import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { Toggle } from '../ui/toggle'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip'
import { formatTokens } from './usage-formatters'

type TokenSeries<T> = {
  key: string
  label: string
  color: string
  tokens: (entry: T) => number
}

export function UsageDailyTokenChart<T extends { day: string }>({
  daily,
  series,
  title,
  description,
  total
}: {
  daily: T[]
  series: TokenSeries<T>[]
  title: string
  description: string
  total?: (entry: T) => number
}): React.JSX.Element {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set())
  const visible = series.filter(({ key }) => !hidden.has(key))
  const days = daily.slice(-10).map((entry) => {
    const values = visible.map(({ tokens }) => tokens(entry))
    const height = values.reduce((sum, value) => sum + value, 0)
    return { entry, values, height }
  })
  const max = Math.max(1, ...days.map(({ height }) => height))
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <div className="mb-3">
        <h4 className="text-sm font-semibold text-foreground">{title}</h4>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <TooltipProvider delayDuration={120}>
        <div className="grid h-56 grid-cols-10 items-end gap-3">
          {days.map(({ entry, values, height }) => (
            <div key={entry.day} className="flex h-full min-w-0 flex-col justify-end gap-2">
              <span className="text-center text-2xs tabular-nums text-muted-foreground">
                {formatTokens(hidden.size === 0 && total ? total(entry) : height)}
              </span>
              <div className="flex min-h-0 flex-1 items-end justify-center">
                <div className="flex h-full w-full max-w-12 flex-col-reverse overflow-hidden rounded-t-sm bg-muted">
                  {visible.map(({ key, label, color }, index) => {
                    const value = values[index]
                    return value > 0 ? (
                      <Tooltip key={key}>
                        <TooltipTrigger asChild>
                          <div className={color} style={{ height: `${(value / max) * 100}%` }} />
                        </TooltipTrigger>
                        <TooltipContent side="top" sideOffset={4}>
                          <div>{entry.day}</div>
                          <div>
                            {label}: {value.toLocaleString()}{' '}
                            {translate(
                              'auto.components.stats.CodexUsageDailyChart.e4bdcf0071',
                              'tokens'
                            )}
                          </div>
                        </TooltipContent>
                      </Tooltip>
                    ) : null
                  })}
                </div>
              </div>
              <span className="text-center text-2xs text-muted-foreground">
                {entry.day.slice(5)}
              </span>
            </div>
          ))}
        </div>
      </TooltipProvider>
      <div className="mt-3 flex flex-wrap gap-2">
        {series.map(({ key, label, color }) => {
          const pressed = !hidden.has(key)
          return (
            <Toggle
              key={key}
              type="button"
              variant="segmented"
              size="xs"
              pressed={pressed}
              disabled={pressed && visible.length === 1}
              onPressedChange={(next) => {
                setHidden((current) => {
                  const updated = new Set(current)
                  if (next) {
                    updated.delete(key)
                  } else {
                    updated.add(key)
                  }
                  return updated
                })
              }}
            >
              <span className={`size-2 rounded-full ${color}`} aria-hidden />
              {label}
            </Toggle>
          )
        })}
      </div>
    </section>
  )
}
