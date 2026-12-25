import { sealBaseline } from './baseline-export-v1.ts'
import { heldOutAnswersIn } from './hidden-check-exposure.mjs'
import {
  PORTABLE_CONFIGURATION_FIELDS,
  PORTABLE_RECORD_FIELDS,
  PORTABLE_RUN_FIELDS,
  fieldsOutsideAllowlist,
  holdsPersonalOrSecretText
} from './portable-baseline-fields.ts'
import { readRunRecordsExport } from './run-records-v1.ts'

/** Why `value` may not leave, or null when all of it may. */
function reasonToWithhold(value, allowed, tasks) {
  if (fieldsOutsideAllowlist(value, allowed).length > 0) {
    return 'field-not-portable'
  }
  if (holdsPersonalOrSecretText(value)) {
    return 'value-not-portable'
  }
  const text = JSON.stringify(value)
  return tasks.some((task) => heldOutAnswersIn(task, text).length > 0) ? 'held-out-answer' : null
}

/** A record's digest covers all of it, so a record leaves whole or not at all. */
export function withoutContent(record, withheldBecause) {
  const { recordId, armId, configurationDigest, taskId, snapshotDigest, repetition } = record
  const { status } = record
  return {
    recordId,
    armId,
    configurationDigest,
    taskId,
    snapshotDigest,
    repetition,
    status,
    withheldBecause
  }
}

/**
 * Reduces the benchmark's run records to what may leave this machine.
 *
 * @param {unknown} value The content of a `run-records.json`.
 * @param {{ tasks: object[] }} corpus From `loadCorpus`. It holds the answers to look for, so it has
 *   to be the corpus that the run used.
 * @returns {import('./baseline-export-v1.ts').BaselineExport}
 */
export function redactBaseline(value, { tasks }) {
  const reading = readRunRecordsExport(value)
  if (!reading.ok) {
    throw new Error(`These run records cannot be used:\n${reading.problems.join('\n')}`)
  }
  const { corpus, run, arms, records } = reading.export
  const known = new Set(tasks.map(({ taskDigest }) => taskDigest))
  const changed = corpus.tasks.filter(({ taskDigest }) => !known.has(taskDigest))
  if (changed.length > 0) {
    const names = changed.map(({ taskId }) => taskId).join(', ')
    throw new Error(`Export this from the checkout that ran it. Its tasks changed since: ${names}`)
  }
  const header = { corpus, run, armIds: arms.map(({ armId }) => armId) }
  const refusal = reasonToWithhold(header, PORTABLE_RUN_FIELDS, tasks)
  if (refusal) {
    throw new Error(`The corpus, the run or the name of an arm cannot be exported: ${refusal}`)
  }

  const judgedArms = arms.map((arm) => ({
    arm,
    withheldBecause: reasonToWithhold(arm.configuration, PORTABLE_CONFIGURATION_FIELDS, tasks)
  }))
  const withheldArmIds = new Set(
    judgedArms.flatMap(({ arm, withheldBecause }) => (withheldBecause ? [arm.armId] : []))
  )
  const judgedRecords = records.map((record) => ({
    record,
    withheldBecause: withheldArmIds.has(record.armId)
      ? 'configuration-withheld'
      : reasonToWithhold(record, PORTABLE_RECORD_FIELDS, tasks)
  }))
  return sealBaseline({
    corpus,
    run,
    arms: judgedArms.flatMap(({ arm, withheldBecause }) => (withheldBecause ? [] : [arm])),
    records: judgedRecords.flatMap(({ record, withheldBecause }) =>
      withheldBecause ? [] : [record]
    ),
    withheld: {
      arms: judgedArms.flatMap(({ arm: { armId, role, configurationDigest }, withheldBecause }) =>
        withheldBecause ? [{ armId, role, configurationDigest, withheldBecause }] : []
      ),
      records: judgedRecords.flatMap(({ record, withheldBecause }) =>
        withheldBecause ? [withoutContent(record, withheldBecause)] : []
      )
    }
  })
}
