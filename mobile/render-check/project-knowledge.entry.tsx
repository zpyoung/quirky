import { registerRootComponent } from 'expo'
import { ProjectKnowledgeScene } from './project-knowledge-scene'
import { RenderCheckRoot } from './render-check-root'

registerRootComponent(() => <RenderCheckRoot scene={ProjectKnowledgeScene} />)
