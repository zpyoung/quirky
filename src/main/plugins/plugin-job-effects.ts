/** A port throws this only when nothing left the host, so the effect may run again. */
export class EffectNotStartedError extends Error {
  constructor(cause: unknown) {
    super('effect_not_started', { cause })
  }
}

export async function beforeDispatch<T>(prepare: () => Promise<T>): Promise<T> {
  try {
    return await prepare()
  } catch (error) {
    throw new EffectNotStartedError(error)
  }
}

/** Runs one job effect behind its receipt: intent, effect, result, then the job's lease. */
export async function runJobEffect(
  call: (method: string, input: unknown) => Promise<unknown>,
  request: { kind: string; operationId: unknown; digest: string; lease: unknown },
  check: () => void,
  perform: () => Promise<unknown>
): Promise<unknown> {
  const prior = await call('authorize', request)
  if (prior) {
    check()
    return prior
  }
  let result: unknown
  try {
    await beforeDispatch(async () => check())
    result = await perform()
  } catch (error) {
    if (!(error instanceof EffectNotStartedError)) {
      throw error
    }
    // A receipt that can't be updated stays unknown, and the caller still gets the real reason.
    await call('fail', request).catch(() => {})
    throw error.cause
  }
  // Saved first, so losing the grant or lease during the effect does not lose its result.
  const saved = await call('complete', { ...request, result })
  check()
  await call('jobs.verify', { lease: request.lease })
  return saved
}
