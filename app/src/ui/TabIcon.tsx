/** Ícones das abas do topo (traço, 24×24, como o da engrenagem). */
import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';

export type TabIconName = 'pedais' | 'mais' | 'presets' | 'gravar';

export function TabIcon({ name, color, size = 24 }: { name: TabIconName; color: string; size?: number }) {
  const p = { stroke: color, strokeWidth: 1.9, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, fill: 'none' };
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {name === 'pedais' && (
        // pedal: caixa, dois knobs e o botão de pisar
        <>
          <Rect x={5} y={2.5} width={14} height={19} rx={2.5} {...p} />
          <Circle cx={9} cy={7} r={1.6} {...p} />
          <Circle cx={15} cy={7} r={1.6} {...p} />
          <Rect x={8} y={13} width={8} height={5.5} rx={1.2} {...p} />
        </>
      )}
      {name === 'mais' && (
        // equalizador: três faders
        <>
          <Line x1={6} y1={3} x2={6} y2={21} {...p} />
          <Line x1={12} y1={3} x2={12} y2={21} {...p} />
          <Line x1={18} y1={3} x2={18} y2={21} {...p} />
          <Rect x={3.8} y={13} width={4.4} height={3.2} rx={1} {...p} fill={color} />
          <Rect x={9.8} y={6} width={4.4} height={3.2} rx={1} {...p} fill={color} />
          <Rect x={15.8} y={10.5} width={4.4} height={3.2} rx={1} {...p} fill={color} />
        </>
      )}
      {name === 'presets' && (
        // biblioteca de timbres: camadas
        <>
          <Path d="M12 3 L21 7.5 L12 12 L3 7.5 Z" {...p} />
          <Path d="M3 12 L12 16.5 L21 12" {...p} />
          <Path d="M3 16.5 L12 21 L21 16.5" {...p} />
        </>
      )}
      {name === 'gravar' && (
        // studio: microfone
        <>
          <Rect x={9} y={2.5} width={6} height={11.5} rx={3} {...p} />
          <Path d="M5.5 11 a6.5 6.5 0 0 0 13 0" {...p} />
          <Line x1={12} y1={17.5} x2={12} y2={21} {...p} />
          <Line x1={8.5} y1={21} x2={15.5} y2={21} {...p} />
        </>
      )}
    </Svg>
  );
}
