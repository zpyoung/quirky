import { useState } from 'react'
import { View } from 'react-native'
import { MobileNativeChatProjectKnowledge } from '../src/session/MobileNativeChatProjectKnowledge'
import { createProjectKnowledgeSources } from './project-knowledge-host'

/** The real row and sheet of what a project has learned, over scripted hosts. */
export function ProjectKnowledgeScene() {
  const [sources] = useState(createProjectKnowledgeSources)
  return (
    <View>
      {sources.map((source) => (
        <MobileNativeChatProjectKnowledge key={source.sessionId} source={source} busy={false} />
      ))}
    </View>
  )
}
