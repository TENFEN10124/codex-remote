import React, { useState } from 'react'
import { Text, View, Pressable } from 'react-native'
import { ChevronDown, ChevronRight, Terminal } from 'lucide-react-native'
import { s, sub } from './ui'
import { palette } from './hub.json'
export function Fold({
  label,
  children,
  code = false,
  freeze,
}: {
  label: string
  children: React.ReactNode
  code?: boolean
  freeze: () => void
}) {
  const [open, toggle] = useState(false)
  const Icon = open ? ChevronDown : ChevronRight
  return (
    <View style={{ gap: 8 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => {
          freeze()
          toggle(!open)
        }}
        style={[
          s.row,
          {
            minHeight: 40,
            paddingHorizontal: 10,
            borderRadius: 10,
            backgroundColor: code ? palette.input : palette.panel,
          },
        ]}
      >
        <Terminal color={sub} size={15} />
        <Text style={[s.muted, { flex: 1 }]}>{label}</Text>
        <Icon size={16} color={sub} />
      </Pressable>
      {open && children}
    </View>
  )
}
