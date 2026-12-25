type Fields = Record<string, unknown>

/** What one test run says about itself. The approval in a test has to name the same. */
export const RECORDED_RUN = {
  source: 'catalog-tests',
  environment: 'ci',
  run: 'ci-4821',
  build: { kind: 'commit', digest: 'a'.repeat(40) }
}

export const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736'
export const spanId = (number: number): string => String(number).padStart(16, '0')

const valueOf = (value: unknown) =>
  typeof value === 'number'
    ? Number.isInteger(value)
      ? { intValue: String(value) }
      : { doubleValue: value }
    : { stringValue: value }

export const attributesOf = (values: Fields) =>
  Object.entries(values)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ({ key, value: valueOf(value) }))

/** Span `number`, two milliseconds long, as an OpenTelemetry exporter writes it. */
export function recordedSpan(number: number, attributes: Fields = {}, fields: Fields = {}) {
  return {
    traceId: TRACE_ID,
    spanId: spanId(number),
    name: `step ${number}`,
    startTimeUnixNano: `${number}000000`,
    endTimeUnixNano: `${number + 2}000000`,
    attributes: attributesOf({ 'quirky.sequence': number, ...attributes }),
    status: { code: 1 },
    ...fields
  }
}

/** The spans of one program instance. Pass `undefined` for an attribute to leave it out. */
export function recordedBy(spans: readonly unknown[], attributes: Fields = {}) {
  return {
    resource: {
      attributes: attributesOf({
        'service.name': RECORDED_RUN.source,
        'deployment.environment.name': RECORDED_RUN.environment,
        'quirky.run.id': RECORDED_RUN.run,
        'quirky.build.digest': RECORDED_RUN.build.digest,
        'quirky.observation.version': 1,
        ...attributes
      })
    },
    scopeSpans: [{ scope: { name: 'catalog' }, spans }]
  }
}

export const exportOf = (...resourceSpans: unknown[]): string => JSON.stringify({ resourceSpans })
