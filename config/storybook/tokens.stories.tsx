import type { Meta, StoryObj } from '@storybook/react-vite'
import { TokenGallery } from './token-gallery'

const meta = {
  title: 'Design/Tokens',
  component: TokenGallery
} satisfies Meta<typeof TokenGallery>

export default meta

export const Gallery: StoryObj<typeof meta> = {}
