import { translate } from '@/i18n/i18n'

export function getWorkerAutoReleaseTitle(): string {
  return translate(
    'auto.components.settings.OrchestrationPane.workerAutoReleaseTitle',
    'Automatically release finished workers'
  )
}

export function getWorkerAutoReleaseDescription(): string {
  return translate(
    'auto.components.settings.OrchestrationPane.workerAutoReleaseDescription',
    'After a worker reports completion, Quirky saves its output and closes the worker after a grace period unless you keep it open.'
  )
}
