import type { Context } from '@quirky/plugin-sdk'
import { holdsSealedCases } from '../dataset/case-store'
import { EvaluatorVault } from '../dataset/evaluator-vault'
import type { EvaluationsDb } from '../store/evaluations-db'
import { EvaluationRecords } from './evaluation-records'

/**
 * Plans, ledgers and verdicts give labels and results away, so they are sealed once any private
 * case is stored. Without a key, only projects of public samples can be recorded.
 */
export function openRecords(store: EvaluationsDb, vault: EvaluatorVault): EvaluationRecords {
  return new EvaluationRecords(store, {
    seal: (text, place) => vault.seal(text, place, !holdsSealedCases(store)),
    unseal: (stored, place) => vault.unseal(stored, place)
  })
}

/** For a command that needs the records, but none of the cases. */
export async function openedRecords(
  { secrets }: Pick<Context, 'secrets'>,
  store: EvaluationsDb
): Promise<EvaluationRecords> {
  return openRecords(store, await EvaluatorVault.open(secrets, holdsSealedCases(store)))
}
