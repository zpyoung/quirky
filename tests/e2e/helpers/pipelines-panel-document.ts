import { readFileSync } from 'node:fs'

const read = (name: string) => readFileSync(`plugins/pipelines/src/ui/${name}`, 'utf8')

type Invoke = (command: string, input: never) => unknown
type Navigate = (target: Record<string, string>) => Promise<void>
type Restore = (saved: Record<string, string>) => void
type SavePlace = {
  title: string
  offer: (offer: { projectKey: string; title: string; record: object }) => Promise<boolean>
}

/** Runs the real panel script in the test document, as the packed bundle does. */
export function openPipelinesPanel(
  invoke: Invoke,
  savePlace?: SavePlace
): { navigate: Navigate; restore: Restore } {
  const source = [
    'locales',
    'test-commands-view',
    'stage-exact-copies',
    'stage-handoff-view',
    'stage-wait-view',
    'run-detail-locales',
    'run-export',
    'run-history-paging',
    'legacy-history',
    'pipeline-editor-model',
    'pipeline-canvas-view',
    'pipeline-inspector-view',
    'pipeline-library-views',
    'run-detail-view',
    'run-recovery-locales',
    'run-recovery-view',
    'run-recovery-follow',
    'replay-content-view',
    'definition-changes-view',
    'pipelines'
  ]
    .map((name) => read(`${name}.js`))
    .join('\n')
    .replace(/^import [^']*'[^']*'\n/gm, '')
    .replace(/^export /gm, '')
  let navigate: Navigate = async () => {}
  let restore: Restore = () => {}
  document.body.innerHTML = read('pipelines.html')
  new Function(
    'invoke',
    'captureDestination',
    'offerCapture',
    'onPanelSlot',
    'registerView',
    'onPanelShown',
    'openAgentSession',
    source
  )(
    invoke,
    async () => (savePlace ? { title: savePlace.title } : null),
    savePlace?.offer,
    (handler: Navigate) => {
      navigate = handler
    },
    (_version: number, _capture: () => unknown, handler: Restore) => {
      restore = handler
    },
    () => {},
    async () => false
  )
  return { navigate, restore }
}
