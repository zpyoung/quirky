/** Older builds parse `kind_payload_json` strictly, so this field has a column of its own. */
export const HEIMDALL_SCHEMA_V5_SQL = `
ALTER TABLE heimdall_enrollment
  ADD COLUMN flow_queries INTEGER CHECK (flow_queries IN (0, 1));
`

export function splitFlowQueries(kindPayload: unknown): {
  kindPayload: unknown
  flowQueries: number | null
} {
  if (
    typeof kindPayload !== 'object' ||
    kindPayload === null ||
    !('flowQueries' in kindPayload) ||
    typeof kindPayload.flowQueries !== 'boolean'
  ) {
    return { kindPayload, flowQueries: null }
  }
  const { flowQueries, ...rest } = kindPayload
  return { kindPayload: rest, flowQueries: flowQueries ? 1 : 0 }
}

export function joinFlowQueries(kindPayload: unknown, flowQueries: number | null): unknown {
  return flowQueries === null || typeof kindPayload !== 'object' || kindPayload === null
    ? kindPayload
    : { ...kindPayload, flowQueries: flowQueries === 1 }
}
