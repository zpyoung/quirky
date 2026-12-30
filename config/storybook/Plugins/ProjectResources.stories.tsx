import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect } from 'storybook/test'
import {
  panelTitle,
  renderProjectResources,
  screens,
  type ResourceArgs
} from './ProjectResources-views'

const meta: Meta<ResourceArgs> = {
  title: 'Plugins/Project Resources',
  tags: ['bundled'],
  parameters: {
    docs: {
      description: {
        component:
          'Bundled plugin. These stories run the shipped Project Resources document in an opaque sandbox with a local command fixture. They do not access desktop files, start agents, or open external sites.'
      }
    }
  },
  argTypes: { screen: { control: 'select', options: screens }, slotId: { control: false } },
  render: renderProjectResources
}
export default meta

type Story = StoryObj<ResourceArgs>

function panelStory(screen: ResourceArgs['screen']): Story {
  return {
    args: { screen },
    async play({ canvas }) {
      // The sandbox has an opaque origin; catalog Playwright coverage checks its visible contents.
      const frame = canvas.getByTitle(panelTitle)
      await expect(frame).toBeVisible()
      await expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
    }
  }
}

export const Library = panelStory('Library')
export const EmptyLibrary = panelStory('Empty library')
export const Loading = panelStory('Loading')
export const Unavailable = panelStory('Unavailable')
export const NoProjectAccess = panelStory('No project access')
export const Collection = panelStory('Collection')
export const Detail = panelStory('Detail')
export const SaveLink = panelStory('Save link')
export const SaveText = panelStory('Save text')
export const SaveFile = panelStory('Save file')
export const SaveRetry = panelStory('Save retry')
export const CaptureReview = panelStory('Capture review')
export const Search = panelStory('Search')
export const Checks = panelStory('Checks')
export const ProjectHome = panelStory('Project home')
export const Presets = panelStory('Presets')
export const PresetPreview = panelStory('Preset preview')
export const StartWorkPreview = panelStory('Start work preview')
export const StartWorkHistory = panelStory('Start work history')
export const PairedLibrary = panelStory('Paired library')
export const PairedHistory = panelStory('Paired history')
