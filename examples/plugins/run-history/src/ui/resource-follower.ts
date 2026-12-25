import {
  ResourceFollower as Follower,
  type ResourceFollowState
} from '@quirky/plugin-sdk/resource-follower'

const PROVIDER = 'quirky.pipelines'
const SCHEMAS = [1]

export type Fields = Readonly<Record<string, unknown>>
export type Invoke = (command: string, input: object) => Promise<unknown>
export type ResourceTarget = { projectKey: string; type: string; key: string }
export type ResourceState = ResourceFollowState

export function fields(value: unknown): Fields {
  return typeof value === 'object' && value !== null ? { ...value } : {}
}

/** Follows one resource of a pipeline run through this panel's own commands. */
export class ResourceFollower extends Follower {
  constructor(target: ResourceTarget, invoke: Invoke, onState: (state: ResourceState) => void) {
    const { projectKey, type, key } = target
    super(
      { projectKey, resource: { provider: PROVIDER, type, key }, schemas: SCHEMAS },
      {
        follow: ({ resource: _resource, ...request }) =>
          invoke('panel.follow', { ...request, type, key }),
        unfollow: (held) => invoke('panel.unfollow', held)
      },
      onState
    )
  }
}
