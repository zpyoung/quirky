import {
  Bell,
  Globe,
  Info,
  MessageSquare,
  Mic,
  SunMoon,
  Terminal,
  Wrench
} from 'lucide-react-native'
import type { MobileSettingsMenuItem } from './mobile-settings-menu'

export function mobileSettingsMenuGroups(
  push: (route: string) => void
): { title: string; items: MobileSettingsMenuItem[] }[] {
  return [
    {
      title: 'Preferences',
      items: [
        { label: 'Appearance', icon: SunMoon, onPress: () => push('/appearance-settings') },
        { label: 'Notifications', icon: Bell, onPress: () => push('/notifications') }
      ]
    },
    {
      title: 'Workspace tools',
      items: [
        { label: 'Terminal', icon: Terminal, onPress: () => push('/terminal-settings') },
        { label: 'Chat UI', icon: MessageSquare, onPress: () => push('/native-chat-settings') },
        { label: 'Browser', icon: Globe, onPress: () => push('/browser-settings') },
        { label: 'Voice', icon: Mic, onPress: () => push('/voice-settings') }
      ]
    },
    {
      title: 'Help',
      items: [
        { label: 'Troubleshooting', icon: Wrench, onPress: () => push('/troubleshoot') },
        { label: 'About', icon: Info, onPress: () => push('/about') }
      ]
    }
  ]
}
