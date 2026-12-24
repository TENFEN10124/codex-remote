import React, { type RefObject, type ReactNode } from 'react'
import { Platform, Pressable, StyleSheet, Text, View, type ViewStyle, type ViewProps } from 'react-native'
import { BlurTargetView, BlurView } from 'expo-blur'
import NativeMaskedView from '@react-native-masked-view/masked-view'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { ArrowDown } from 'lucide-react-native'
import { labels } from './hub.json'
import { green, ink, paper } from './ui'

// The library's legacy NativeMethods mixin no longer resolves as JSX on RN 0.88.
const MaskedView = NativeMaskedView as unknown as React.ComponentType<
  ViewProps & { maskElement: React.ReactElement; androidRenderingMode: 'hardware' | 'software' }
>

const nativeBlur = Platform.OS === 'android' && Platform.Version >= 31
type Target = RefObject<React.ComponentRef<typeof View> | null>

// Keep both blur layers outside the target so they only sample the conversation.
export function MessageSurface({
  ref,
  active,
  children,
}: {
  ref: Target
  active: boolean
  children: ReactNode
}) {
  if (!active || !nativeBlur)
    return (
      <View ref={ref} style={styles.surface}>
        {children}
      </View>
    )
  // Android records only the children of BlurTargetView. Paint the full viewport
  // inside that recording, including the empty area below the final message.
  return (
    <BlurTargetView ref={ref} style={styles.fill}>
      <View collapsable={false} style={styles.surface}>
        {children}
      </View>
    </BlurTargetView>
  )
}

// Fade the actual blur and tint together, with a fixed transition even as the composer grows.
const outset = 32
const ramp = [
  [0, 0],
  [10, 0.06],
  [20, 0.29],
  [32, 0.67],
  [44, 0.93],
  [56, 1],
] as const
const fadeHeight = ramp[ramp.length - 1][0]
const maskImage = `linear-gradient(to bottom, ${ramp.map(([y, a]) => `rgba(0,0,0,${a}) ${y}px`).join(', ')})`
// A parent CSS mask would isolate the backdrop from the conversation.
const webMask = { maskImage, WebkitMaskImage: maskImage } as ViewStyle

function FadeMask() {
  return (
    // Clamp the last stop across the rest of one rectangle. A separate solid
    // view can leave a physical pixel uncovered at fractional Android densities.
    <Svg width="100%" height="100%">
      <Defs>
        <LinearGradient id="dockFade" gradientUnits="userSpaceOnUse" x1={0} y1={0} x2={0} y2={fadeHeight}>
          {ramp.map(([y, a]) => (
            <Stop key={y} offset={y / fadeHeight} stopColor="#000" stopOpacity={a} />
          ))}
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill="url(#dockFade)" />
    </Svg>
  )
}

function Frost({ target, button = false }: { target: Target; button?: boolean }) {
  const fallback = Platform.OS === 'android' && !nativeBlur
  const mask = !button && Platform.OS === 'web' ? webMask : undefined
  const layers = (
    <>
      {!fallback && (
        <BlurView
          {...(nativeBlur ? { blurTarget: target, blurMethod: 'dimezisBlurViewSdk31Plus' as const } : {})}
          tint={nativeBlur ? 'dark' : 'systemThinMaterialDark'}
          intensity={button ? 55 : 40}
          style={[StyleSheet.absoluteFill, mask]}
        />
      )}
      <View
        style={[
          StyleSheet.absoluteFill,
          mask,
          {
            backgroundColor: fallback
              ? 'rgba(24,25,29,0.88)'
              : button
                ? 'rgba(48,55,68,0.55)'
                : 'rgba(20,21,25,0.40)',
          },
        ]}
      />
    </>
  )
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, !button && { top: -outset }]}>
      {button || Platform.OS === 'web' ? (
        layers
      ) : (
        <MaskedView
          style={StyleSheet.absoluteFill}
          maskElement={<FadeMask />}
          androidRenderingMode="hardware"
        >
          {layers}
        </MaskedView>
      )}
    </View>
  )
}

export function ChatDock({
  target,
  onHeight,
  showLatest,
  onLatest,
  children,
}: {
  target: Target
  onHeight: (height: number) => void
  showLatest: boolean
  onLatest: () => void
  children: ReactNode
}) {
  return (
    <View pointerEvents="box-none" style={styles.overlay}>
      {showLatest && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={labels.latest}
          hitSlop={5}
          onPress={onLatest}
          style={({ pressed }) => [styles.latest, pressed && styles.pressed]}
        >
          <Frost target={target} button />
          <View>
            <ArrowDown size={16} strokeWidth={2.3} color={green} />
          </View>
          <Text style={styles.latestText}>{labels.latest}</Text>
        </Pressable>
      )}
      {/* Measuring just the dock prevents the jump button from moving the scroll boundary. */}
      <View style={styles.dock} onLayout={(e) => onHeight(e.nativeEvent.layout.height)}>
        <Frost target={target} />
        {children}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  surface: { flex: 1, backgroundColor: paper },
  overlay: { position: 'absolute', bottom: 0, left: 0, right: 0, gap: 10 },
  dock: {
    paddingHorizontal: 11,
    paddingTop: 6,
    paddingBottom: 11,
    gap: 5,
  },
  latest: {
    zIndex: 1,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 15,
    borderRadius: 24,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(196,217,255,0.26)',
    boxShadow: '0 3px 12px rgba(0,0,0,0.18)',
  },
  pressed: { transform: [{ scale: 0.96 }], borderColor: green },
  latestText: { color: ink, fontSize: 13, fontWeight: '600', lineHeight: 19 },
})
