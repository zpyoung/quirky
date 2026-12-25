import { driftInput } from './drift/drift-contract'
import { findBehaviorDrift } from './drift/drift-query'
import type { OpenIndex } from './flow-provider'
import { proposalInput, traceInput } from './mapping/mapping-contract'
import { proposeMapping } from './mapping/mapping-proposals'
import { traceRequirements } from './mapping/mapping-queries'
import type { IndexContext } from './refresh/index-context'
import { listScenarios, scenariosInput } from './scenarios/scenario-candidates'
import { gapsInput } from './verification/verification-contract'
import { findVerificationGaps } from './verification/verification-gaps'

export const mappingInputs = {
  list_scenarios: scenariosInput,
  trace_requirements: traceInput,
  propose_mapping: proposalInput,
  find_verification_gaps: gapsInput,
  find_behavior_drift: driftInput
}
export type MappingTool = keyof typeof mappingInputs

export const mappingInstructions = `
Links connect what the owner approved in Heimdall to code. trace_requirements without of lists the
objectives. With an objectiveId it lists every obligation of the approved revision: each scenario, and
approved text that no complete scenario covers. With a path and symbol, or a start and a stepId from
trace_flow, it lists the links that lead there. Before you change mapped code, ask it that way. With
citations, which take the path and range that another answer about the same generationId gave, cited in
each link has the positions of the lines that it covers.

To suggest a link, call propose_mapping with the approvalRevision and generationId of the answer you
read. Point at a "step" of trace_flow, a "range" of lines or one function by its symbol, a "test", or
"missing" for behavior that no code has yet. Name one place in each link. Several targets are alternatives for one place, and a
person has to choose. Say in the rationale why the code carries out the scenario, not only that names
match. Only a person can confirm or reject a link, in System Explorer. Don't propose again what was
rejected, and don't ask somebody to confirm what you didn't check.

expects adds a rule for recorded runs: {"rule": "once", "environments": ["ci"]} says that each operation
completes at most once in that function, in runs of those environments. Add it only when the scenario
says so in its own words, one operation ID stands for one piece of work, and the target is one function.
steps names the step manifest that the runs recorded. A confirmed rule stays until a person confirms a
version without it, so repeat expects when you suggest that link again.

"confirmed" says where a requirement lives in the code. It never says that the code works. In
trace_requirements, checkOutcomes and ownership are always "unavailable", so never report an obligation
as passed, failed or ready to deliver because of a link. "stale" and "unresolved" give a reason: look
at the code and the approval again. "unavailable" and "unmapped" are gaps in what is known, not failed
checks. A test or a diagram alone maps nothing. To ask about a changed function that moved, was split or
was merged, name the later place and add its other places as was.

list_scenarios shows the scenarios in one Markdown file. approval is always "none" there, and they
can't be linked. Text becomes a requirement only after quirky heimdall propose-requirements and the
owner's approval. Never treat a scenario that you found as an approved one.

find_verification_gaps puts each obligation beside its links, the changes to linked code and what the
independent verifier in Heimdall says about the files now. Refresh the index first and pass
requireCurrent. Add before with the generationId of an earlier index to see what changed: changeIds
name changes in linked code, unresolvedChangeIds name changes that may be somewhere else, and
compared.unlinked names the ones that no link leads to. compare_behavior has all of them in full.
planned, a confirmed link, verified and contradicted are four separate facts. Only a review of the
current files sets the last two. A link, a finished task, a listed test or an unrelated green check is
never proof. Report verified only as it is given, with asOfMs, and cite evidenceId. coverage and why say
what is missing. contradicted is the reviewer's own finding, so don't start a repair because of it. If you
are doing the independent review yourself, don't use earlier results from this tool.

find_behavior_drift holds the confirmed rules of approved scenarios against recorded runs. A finding is
one occurrence of an operation that completed more than once. It proves nothing about other runs, about
the effect or about the requirement. A result of "none_seen" is not a pass, and insufficient says what
nobody can know from these runs. Don't start a repair, open an issue or report a requirement as failed
because of a finding. Ask for an independent review instead. If you are doing that review yourself, don't
use this as evidence. When you record a run, give each piece of work an operation ID of its own: one that
two of them share is reported although nothing is wrong.
`

export const mappingDescriptions: Record<MappingTool, string> = {
  list_scenarios:
    'List the scenarios in one Markdown file. None of them is approved, and none can be linked.',
  trace_requirements:
    'Follow approved requirements to the code they are linked to, or code back to its requirements.',
  propose_mapping:
    'Suggest that some code carries out an approved scenario. A person confirms or rejects it.',
  find_verification_gaps:
    'List approved requirements that have no current independent pass, an open link or a change in linked code, with the reason for each.',
  find_behavior_drift:
    'Show where recorded runs disagree with a confirmed rule of an approved scenario, beside changed code, missing checks and what is not known. No finding is a verdict.'
}

export const isMappingTool = (name: string): name is MappingTool =>
  Object.hasOwn(mappingInputs, name)

/** Null when the input doesn't match the schema of the tool. */
export async function answerMappingTool(
  name: MappingTool,
  context: IndexContext,
  open: OpenIndex,
  raw: unknown
): Promise<object | null> {
  switch (name) {
    case 'list_scenarios': {
      const { data } = mappingInputs[name].safeParse(raw)
      return data ? listScenarios(context, open, data) : null
    }
    case 'trace_requirements': {
      const { data } = mappingInputs[name].safeParse(raw)
      return data ? traceRequirements(context, open, data) : null
    }
    case 'propose_mapping': {
      const { data } = mappingInputs[name].safeParse(raw)
      return data ? proposeMapping(context, open, data, 'agent') : null
    }
    case 'find_verification_gaps': {
      const { data } = mappingInputs[name].safeParse(raw)
      return data ? findVerificationGaps(context, open, data) : null
    }
    case 'find_behavior_drift': {
      const { data } = mappingInputs[name].safeParse(raw)
      return data ? findBehaviorDrift(context, open, data) : null
    }
  }
}
