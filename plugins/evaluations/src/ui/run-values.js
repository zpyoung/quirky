const UNITS = [
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
  ['second', 1000]
]

export function runValues({ t, language }) {
  const amount = ({ currency, micros }) => {
    const value = Number(micros) / 1_000_000
    const digits = { minimumFractionDigits: 2, maximumFractionDigits: Math.abs(value) < 1 ? 4 : 2 }
    if (/^[A-Z]{3}$/.test(currency ?? '')) {
      return new Intl.NumberFormat(language, { style: 'currency', currency, ...digits }).format(
        value
      )
    }
    return `${new Intl.NumberFormat(language, digits).format(value)} ${currency ?? t('unknownCurrency')}`
  }
  const purposeNames = {
    delivery: t('delivery'),
    unlabelled: t('unlabelled'),
    replay: t('replay'),
    optimization: t('optimization'),
    shadow: t('shadow')
  }
  const total = ({ totals }) =>
    totals.length === 0 ? t('unavailable') : totals.map(amount).join(' + ')
  const withQuality = (text, quality) => `${text} (${t(`quality.${quality}`)})`
  return {
    /** Whoever acts in the desktop app goes by one ID there, which is no name. */
    person: (id) => (id === 'trusted-local:desktop' ? t('desktopApp') : id),
    time: (value) => {
      const date = new Date(value ?? Number.NaN)
      return Number.isNaN(date.getTime())
        ? t('unknown')
        : new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(
            date
          )
    },
    duration: (milliseconds) => {
      if (milliseconds === null) {
        return t('unknown')
      }
      const first = UNITS.findIndex(([, size]) => milliseconds >= size)
      let rest = milliseconds
      return UNITS.slice(first === -1 ? 3 : first)
        .slice(0, 2)
        .map(([unit, size]) => {
          const count = Math.floor(rest / size)
          rest -= count * size
          return new Intl.NumberFormat(language, {
            style: 'unit',
            unit,
            unitDisplay: 'narrow'
          }).format(count)
        })
        .join(' ')
    },
    cost: ({ currency, micros, quality }) =>
      micros === null ? t('unavailable') : withQuality(amount({ currency, micros }), quality),
    total,
    totalWithQuality: ({ totals, quality }) =>
      totals.length === 0 ? total({ totals }) : withQuality(total({ totals }), quality),
    status: (status) => t(`status.${status}`),
    purpose: ({ group, name }) => {
      const key = name ?? group
      return Object.hasOwn(purposeNames, key) ? purposeNames[key] : key
    },
    revision: ({ revision, digest }) => `${revision} · ${digest.slice(0, 8)}`
  }
}
