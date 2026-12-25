import type { OpenIndex } from './flow-provider'
import { observationInputs, type ObservationTool } from './observation/observation-contract'
import type { IndexContext } from './refresh/index-context'

export const observationInstructions = `
Everything above comes from source. What a program did in one test run is separate, and it needs the
owner's approval first. Call request_observations with a binding: the workspaceId, the service name,
environment and run ID the test recorded, and its build, a commit or a manifest digest. The owner
answers in Quirky, and nothing you pass can answer for them. While state is "requested", wait. Don't
ask for a run nobody asked you about, and don't repeat a request that was declined. Then call
import_observations with an OpenTelemetry export in JSON, as text or as a file of that workspace. The
README of this plugin lists the few attributes that are kept. Repeating an import changes nothing.

read_observations pages the spans. Their operation, step, file and symbol are digests, never names.
A span shows that something happened once in that run and build. A missing span, a "missing_parent",
a hole in a sequence, sampling or a skipped version shows nothing, so never conclude that code did not
run, and never order spans by anything but sequence within one stream. An import passes or fails no
check. stop_observations ends importing. erase_observations also deletes, at once for every reader.
"pending" under deletion means that this host still has to clear its disk.
`

export const observationDescriptions: Record<ObservationTool, string> = {
  request_observations:
    'Ask the owner to allow importing the recorded spans of one test run. Repeat to see the answer.',
  import_observations:
    'Import an OpenTelemetry JSON export of an approved run. Keeps structure, timing and digests only.',
  observation_status:
    'List approvals for recorded spans. With an approvalId, also count spans, gaps and refusals.',
  read_observations: 'Page through the spans imported for one run.',
  stop_observations: 'End importing for one run. Imported spans stay until they expire.',
  erase_observations: 'Delete the imported spans of one run, or of all runs in the project.'
}

export const isObservationTool = (name: string): name is ObservationTool =>
  Object.hasOwn(observationInputs, name)

/** Null when the input doesn't match the schema of the tool. */
export async function answerObservations(
  name: ObservationTool,
  context: IndexContext,
  projectKey: string,
  { observations }: OpenIndex,
  raw: unknown
): Promise<object | null> {
  switch (name) {
    case 'request_observations': {
      const { data } = observationInputs[name].safeParse(raw)
      return data ? observations.request(context, projectKey, data) : null
    }
    case 'import_observations': {
      const { data } = observationInputs[name].safeParse(raw)
      return data ? observations.import(context, projectKey, data) : null
    }
    case 'observation_status': {
      const { data } = observationInputs[name].safeParse(raw)
      return data ? observations.status(context, projectKey, data) : null
    }
    case 'read_observations': {
      const { data } = observationInputs[name].safeParse(raw)
      return data ? observations.read(projectKey, data) : null
    }
    case 'stop_observations': {
      const { data } = observationInputs[name].safeParse(raw)
      return data ? observations.stop(context, projectKey, data) : null
    }
    case 'erase_observations': {
      const { data } = observationInputs[name].safeParse(raw)
      return data ? observations.erase(context, projectKey, data) : null
    }
  }
}
