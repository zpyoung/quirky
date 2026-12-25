/** Names and figures that the report and one objection show the same way. */
export function detectorValues({ t, values, language }) {
  const percent = (share) =>
    new Intl.NumberFormat(language, { style: 'percent' }).format(share / 100)
  const nameOf = ({ kind, id, agent, model }) => {
    if (kind === 'pull-request' || kind === 'delivery') {
      return t(`checks.kind.${kind}`)
    }
    const who = [agent, model].filter(Boolean).join(' ')
    const name = kind === 'review' ? id.replace(/:reviewer$/, '') : id
    return `${t(`checks.kind.${kind}`)} ${name}${who ? ` (${who})` : ''}`
  }
  return {
    nameOf,
    /** Two versions of one reviewer have the same name, so the revision goes with it. */
    detector: (detector) =>
      detector.revision
        ? `${nameOf(detector)} · ${detector.revision.slice(0, 8)}`
        : nameOf(detector),
    /** Always with its denominator and how sure it is, because a share of nothing isn't zero. */
    share: ({ count, of, interval }) =>
      interval === null
        ? t('noneMeasured')
        : t('checks.share', {
            count,
            total: of,
            low: percent(interval.low),
            high: percent(interval.high)
          }),
    time: ({ ms, measured, missing }) =>
      measured === 0
        ? t('noneMeasured')
        : missing === 0
          ? values.duration(ms)
          : t('checks.timePartly', { time: values.duration(ms), count: missing }),
    perCatch: (result) => {
      if (result === null) {
        return t('checks.runnerCostUnknown')
      }
      if (result.state === 'no-success') {
        return t('checks.noCatch')
      }
      if (result.state === 'no-cost') {
        return t('outcomes.noCost')
      }
      const totals = result.amounts
      const amount = result.isEstimated
        ? values.totalWithQuality({ totals, quality: 'estimated' })
        : values.total({ totals })
      return result.state === 'final' ? amount : t('outcomes.notFinal', { amount })
    }
  }
}

/** The workspace and commit of an input, or that nobody recorded it. */
export function inputText(input, { t }) {
  if (input === null) {
    return t('checks.inputUnknown')
  }
  const [member, , ...content] = JSON.parse(input)
  return `${member} ${content.map((part) => part.slice(0, 12)).join(' ')}`
}
