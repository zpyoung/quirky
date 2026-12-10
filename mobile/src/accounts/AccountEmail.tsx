import { Text, type StyleProp, type TextStyle } from 'react-native'

export function AccountEmail({ text, style }: { text: string; style: StyleProp<TextStyle> }) {
  return (
    <Text style={style} numberOfLines={1} ellipsizeMode="middle" accessibilityLabel={text}>
      {text}
    </Text>
  )
}
