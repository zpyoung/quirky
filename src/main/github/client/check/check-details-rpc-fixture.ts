import '../../../runtime/rpc/unused-default-rpc-methods.test-fixture'
import { RpcDispatcher } from '../../../runtime/rpc/dispatcher'
import { GITHUB_PULL_REQUEST_METHODS } from '../../../runtime/rpc/methods/github-pull-request-methods'
import type { QuirkyRuntimeService } from '../../../runtime/quirky-runtime'
import { getPRCheckDetails } from './get-pr-check-details'

/** The real `github.prCheckDetails` RPC method over a runtime that reads check details in `/folder`. */
export function checkDetailsDispatcher(): RpcDispatcher {
  const runtime = {
    getRuntimeId: () => 'check-details-runtime',
    getRepoPRCheckDetails: (
      _repo: string,
      args: Parameters<typeof getPRCheckDetails>[1],
      signal?: AbortSignal
    ) => getPRCheckDetails('/folder', args, undefined, {}, signal)
  }
  return new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This explicit registry invokes only getRuntimeId and getRepoPRCheckDetails.
    runtime: runtime as unknown as QuirkyRuntimeService,
    methods: GITHUB_PULL_REQUEST_METHODS
  })
}
