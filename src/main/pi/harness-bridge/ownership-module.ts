import { OWNERSHIP_CONTRACT } from '../../../shared/harness-bridge/ownership-contract'
import type { ChatOwnership } from '../../native-chat/change-ownership/chat-ownership'
import {
  defineHostModule,
  HarnessBridgeError,
  hostRequest,
  type HostHarnessModule,
  type HostModuleCall
} from './host-module'

const { requests } = OWNERSHIP_CONTRACT

/** Carries what the agent plans, edits and asks to the chat's owners, and their words back. It decides
 *  nothing: what holds the work is read from the files, whether or not this module is told of them. */
export function ownershipModule(current: () => ChatOwnership | null): HostHarnessModule {
  const owners = ({ note }: HostModuleCall): ChatOwnership => {
    const chat = current()
    if (!chat) {
      throw new HarnessBridgeError('failed', 'this chat has no host to look up owners')
    }
    chat.writesWith(note)
    return chat
  }
  return {
    ...defineHostModule(OWNERSHIP_CONTRACT, {
      requests: {
        available: hostRequest(requests.available, (_params, call) => owners(call).available()),
        plan: hostRequest(requests.plan, (plan, call) => owners(call).plan(plan)),
        status: hostRequest(requests.status, (_params, call) => owners(call).status()),
        ask: hostRequest(requests.ask, ({ domain, context }, call) =>
          owners(call).ask(domain, context)
        ),
        exclusive: hostRequest(requests.exclusive, ({ domain }, call) =>
          owners(call).exclusive(domain)
        ),
        target: hostRequest(requests.target, ({ path, told }, call) =>
          owners(call).target(path, told)
        ),
        news: hostRequest(requests.news, ({ told }, call) => owners(call).unreadNews(told))
      },
      events: {}
    }),
    stopped: () => current()?.writesWith(null)
  }
}
