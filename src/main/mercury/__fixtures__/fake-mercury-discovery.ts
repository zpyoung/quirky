// What the scripted Mercury owner reports about itself: an owner that qualifies, so a test changes
// one field to model an old or mismatched host.

export const FAKE_DISCOVERED_METHODS = [
  'ping',
  'gateway.ping',
  'rpc.discover',
  'runtime.describe',
  'session.create',
  'session.resume',
  'session.events.since',
  'session.interrupt',
  'prompt.submit',
  'prompt.receipt',
  'prompt.cancel',
  'prompt.resolve_unknown',
  'approval.respond',
  'clarify.respond',
  'session.policy.bind',
  'session.policy.get',
  'session.policy.revoke',
  'session.context.refresh'
] as const

export function fakeDescription(owner: {
  profileId: string
  instanceId: string
  authorityEpoch: number
}): Record<string, unknown> {
  return {
    profile_id: owner.profileId,
    instance_id: owner.instanceId,
    authority_epoch: owner.authorityEpoch,
    capabilities: [
      'session-authority-v1',
      'rust-engine-subset-v1',
      'event-replay-v1',
      'session-recovery-v1',
      'execution-policy-v1'
    ],
    authorization: {
      contract: 'execution-policy-v1',
      supported_versions: [1],
      required: true,
      methods: ['session.policy.bind', 'session.policy.get', 'session.policy.revoke']
    }
  }
}
