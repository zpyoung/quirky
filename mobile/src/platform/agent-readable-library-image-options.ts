import * as ImagePicker from 'expo-image-picker'
import { Platform } from 'react-native'

export function agentReadableLibraryImageOptions(): ImagePicker.ImagePickerOptions {
  // Android only re-encodes HEIC when quality is below 1.
  return Platform.OS === 'android'
    ? { quality: 0.99 }
    : {
        quality: 1,
        preferredAssetRepresentationMode:
          ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible
      }
}
