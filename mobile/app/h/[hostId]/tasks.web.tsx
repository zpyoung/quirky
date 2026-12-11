import { MobileTasksScreen } from '../../../src/tasks/MobileTasksScreen'
import { useLocalSearchParams } from 'expo-router'
import { firstParam } from '../../../src/navigation/route-param-reader'
import { MobileIssuesScreen } from '../../../src/issues/MobileIssuesScreen'

/**
 * The page's route for the tasks screen: the screen itself. The native route file mounts the shell, whose
 * native view module throws at import in a browser, and the manifest imports every route.
 */
export default function MobileTasksRoute() {
  const { taskSource } = useLocalSearchParams<{ taskSource?: string | string[] }>()
  if (firstParam(taskSource) === 'quirky-issues') {
    return <MobileIssuesScreen />
  }
  return <MobileTasksScreen />
}
