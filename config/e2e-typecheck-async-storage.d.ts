// The AsyncStorage surface imported by the mobile transport in the desktop E2E project.
declare const storage: {
  getItem(key: string): Promise<string | null>
  setItem(key: string, value: string): Promise<void>
}
export default storage
