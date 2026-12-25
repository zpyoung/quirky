import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { findAnswerLeaks } from './answer-leaks'
import { DatasetProblem, type CaseBody, type CaseCheck } from './case-store'
import type { CaseChange, CaseFacts } from './evaluation-case'
import type { EvaluationWorkspaces } from './evaluation-workspaces'
import { runHiddenTests, type TestOutcome } from './hidden-test-run'
import { buildParticipantRepository, type RepositoryBases } from './participant-repository'

function describe(result: TestOutcome): string {
  const summary =
    result.outcome === 'unavailable'
      ? result.reason
      : result.outcome === 'passed'
        ? 'every check passed'
        : `failed: ${result.failedChecks.join(', ')}`
  return result.outcome === 'passed' ? summary : `${summary}\n${result.output}`.trim()
}

/** Proves the case instead of trusting it. A person still has to review it. */
export async function verifyCase(
  { facts, body }: { facts: CaseFacts; body: CaseBody },
  workspaces: EvaluationWorkspaces,
  repositories: RepositoryBases
): Promise<CaseCheck[]> {
  const { participant, answers } = body
  return workspaces.withEvaluatorDirectory(async (directory) => {
    const root = join(directory, 'participant')
    await mkdir(root)
    try {
      await buildParticipantRepository(root, participant, repositories)
    } catch (error) {
      if (error instanceof DatasetProblem) {
        return [{ part: 'base', passed: false, detail: error.message }]
      }
      throw error
    }
    const leaks = await findAnswerLeaks(root, participant, answers)
    const run = async (name: string, submission: CaseChange | null) => {
      const place = join(directory, name)
      await mkdir(place)
      return runHiddenTests(place, participant, answers, submission, repositories)
    }
    const asGiven = await run('as-given', null)
    const checks: CaseCheck[] = [
      { part: 'base', passed: true, detail: 'rebuilt' },
      {
        part: 'hidden-answers',
        passed: leaks.length === 0,
        detail: leaks.length === 0 ? 'none found' : leaks.join('\n')
      }
    ]
    if (facts.label === 'clean-control') {
      return [
        ...checks,
        { part: 'control', passed: asGiven.outcome === 'passed', detail: describe(asGiven) }
      ]
    }
    const annotated = [...new Set(answers.defects.flatMap(({ failsChecks }) => failsChecks))].sort()
    const reference = await run('reference', answers.reference)
    return [
      ...checks,
      {
        part: 'defect',
        // Anything else that fails is a second defect nobody described.
        passed:
          asGiven.outcome === 'failed' &&
          [...asGiven.failedChecks].sort().join() === annotated.join(),
        detail: describe(asGiven)
      },
      { part: 'reference', passed: reference.outcome === 'passed', detail: describe(reference) }
    ]
  })
}
