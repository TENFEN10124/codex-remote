import React from 'react'
import { View, Text, ScrollView } from 'react-native'
import Svg, { Circle, Line, Rect, Polyline } from 'react-native-svg'
import { ArrowDown } from 'lucide-react-native'
import type { Chart } from './charts'
import { s, sub, ink, green, line, paper } from './ui'
const tones = [green, '#59d0ab', '#f6b669', '#ba9aff', '#f6839f', '#62cfef']
export function ChartView({ data }: { data: Chart }) {
  if (data.type === 'flow')
    return (
      <View style={[s.card, { alignItems: 'center', gap: 5 }]}>
        {data.steps.map((step, i) => (
          <React.Fragment key={i}>
            {i > 0 && <ArrowDown size={16} color={sub} />}
            <Text
              selectable
              style={[
                s.p,
                {
                  paddingVertical: 8,
                  paddingHorizontal: 16,
                  borderColor: green,
                  borderRadius: 10,
                  borderWidth: 1,
                  textAlign: 'center',
                },
              ]}
            >
              {step}
            </Text>
          </React.Fragment>
        ))}
      </View>
    )
  const { values, labels, type, title } = data
  const total = values.reduce((a, b) => a + b, 0)
  const min = Math.min(0, ...values),
    max = Math.max(0, ...values)
  const y = (v: number) => 8 + (112 * (max - v)) / (max - min || 1)
  let offset = 0
  return (
    <View style={s.card}>
      {!!title && <Text style={s.title}>{title}</Text>}
      {type === 'pie' ? (
        <View style={s.row}>
          <Svg width={108} height={108} viewBox="0 0 108 108">
            {values.map((v, i) => {
              const length = (v / total) * 2 * Math.PI * 42
              const start = offset
              offset += length
              return v > 0 ? (
                <Circle
                  key={i}
                  cx={54}
                  cy={54}
                  r={42}
                  fill="none"
                  stroke={tones[i % tones.length]}
                  strokeWidth={19}
                  strokeDasharray={[length, 2 * Math.PI * 42 - length]}
                  rotation={(start / (2 * Math.PI * 42)) * 360 - 90}
                  origin="54,54"
                />
              ) : null
            })}
          </Svg>
          <View style={{ flex: 1, gap: 7 }}>
            {labels.map((label, i) => (
              <View key={i} style={[s.row, { gap: 6 }]}>
                <View style={[s.dot, { backgroundColor: tones[i % tones.length] }]} />
                <Text style={[s.muted, { flex: 1, color: ink }]}>{label}</Text>
                <Text style={s.muted}>{values[i]}</Text>
              </View>
            ))}
          </View>
        </View>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator nestedScrollEnabled>
          <View style={{ gap: 6 }}>
            <View style={s.row}>
              {values.map((v, i) => (
                <Text key={i} style={[s.label, { textAlign: 'center', width: 62 }]}>
                  {v}
                </Text>
              ))}
            </View>
            <Svg width={72 * values.length - 10} height={128}>
              <Line x1={0} x2={72 * values.length - 10} y1={y(0)} y2={y(0)} stroke={line} />
              {type === 'line' && (
                <Polyline
                  points={values.map((v, i) => 31 + 72 * i + ',' + y(v)).join(' ')}
                  fill="none"
                  stroke={green}
                  strokeWidth={2.5}
                />
              )}
              {values.map((v, i) =>
                type === 'bar' ? (
                  <Rect
                    key={i}
                    x={14 + 72 * i}
                    width={34}
                    y={Math.min(y(0), y(v))}
                    height={Math.abs(y(0) - y(v))}
                    rx={4}
                    fill={v < 0 ? tones[4] : green}
                  />
                ) : (
                  <Circle key={i} cx={31 + 72 * i} cy={y(v)} r={4} stroke={paper} fill={green} />
                ),
              )}
            </Svg>
            <View style={s.row}>
              {labels.map((l, i) => (
                <Text key={i} style={[s.small, { width: 62, textAlign: 'center' }]}>
                  {l}
                </Text>
              ))}
            </View>
          </View>
        </ScrollView>
      )}
    </View>
  )
}
