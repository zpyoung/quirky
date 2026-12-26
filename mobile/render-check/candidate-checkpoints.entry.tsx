import { registerRootComponent } from 'expo'
import { CandidateCheckpointsScene } from './candidate-checkpoints-scene'
import { RenderCheckRoot } from './render-check-root'

registerRootComponent(() => <RenderCheckRoot scene={CandidateCheckpointsScene} />)
