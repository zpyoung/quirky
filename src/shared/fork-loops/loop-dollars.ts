const MICROS_PER_DOLLAR = 1_000_000
const SMALLEST_SHOWN_CENT = 0.01

/** An amount under a cent keeps its digits, so work that cost something never reads as free. */
export function formatDollars(dollars: number): string {
  if (dollars <= 0 || dollars >= SMALLEST_SHOWN_CENT) {
    return `$${dollars.toFixed(2)}`
  }
  const digits = dollars.toFixed(6).replace(/0+$/, '')
  return digits === '0.' ? '<$0.000001' : `$${digits}`
}

export function formatMicros(micros: number): string {
  return formatDollars(micros / MICROS_PER_DOLLAR)
}
