import { DELEGATION_CONTRACT } from '../../../shared/harness-bridge/delegation-contract'
import type {
  ChatDelegation,
  DelegationAnswer
} from '../../native-chat/delegation/host-delegations'
import {
  defineHostModule,
  HarnessBridgeError,
  hostRequest,
  type HostHarnessModule
} from './host-module'

const { requests } = DELEGATION_CONTRACT

const answered = (answer: DelegationAnswer) => ({
  id: null,
  ...answer
})

/** Runs the tasks a lead hands over, and learns from Pi whether the lead got their results. */
export function delegationModule(current: () => ChatDelegation | null): HostHarnessModule {
  const delegation = (): ChatDelegation => {
    const chat = current()
    if (!chat) {
      throw new HarnessBridgeError('failed', 'this chat can’t delegate')
    }
    return chat
  }
  return {
    ...defineHostModule(DELEGATION_CONTRACT, {
      requests: {
        start: hostRequest(requests.start, async (params, { signal }) =>
          answered(await delegation().start(params, signal))
        ),
        results: hostRequest(requests.results, async (params, { signal }) =>
          answered(await delegation().results(params, signal))
        ),
        stop: hostRequest(requests.stop, async (target) =>
          answered(await delegation().stop(target))
        )
      },
      events: {}
    }),
    toolReported: ({ phase, toolCallId, isError }) => {
      if (phase === 'end') {
        current()?.toolEnded(toolCallId, isError === true)
      }
    },
    stopped: () => current()?.leadStopped()
  }
}
