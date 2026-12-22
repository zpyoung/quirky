import {
  localRuntimeApi,
  type LocalRuntimeMethods
} from '@/runtime/local-runtime-call.test-fixture'

const HOSTED_REVIEW_METHODS = [
  'forBranch',
  'getCreationEligibility',
  'create',
  'createStacked'
] as const

type RuntimeDouble = {
  call: (args: { method: string; params?: unknown; callId?: string }) => unknown
  cancelCall?: (callId: string) => void
}

/**
 * This machine's `hostedReview.*` methods, each answered by the stub of that name, which receives
 * the method's params. Every other method goes to `rest`. `stubs` is read per call.
 */
export function localHostedReviewRuntimeApi(
  stubs: () => object,
  rest: RuntimeDouble = localRuntimeApi({})
): RuntimeDouble {
  const methods: LocalRuntimeMethods = {}
  for (const name of HOSTED_REVIEW_METHODS) {
    methods[`hostedReview.${name}`] = (params: unknown) => {
      const stub: unknown = Reflect.get(stubs(), name)
      if (typeof stub !== 'function') {
        throw new Error(`no stub for hostedReview.${name}`)
      }
      return Reflect.apply(stub, undefined, [params])
    }
  }
  const reviews = localRuntimeApi(methods)
  return {
    call: (args) =>
      args.method.startsWith('hostedReview.') ? reviews.call(args) : rest.call(args),
    cancelCall: rest.cancelCall
  }
}
