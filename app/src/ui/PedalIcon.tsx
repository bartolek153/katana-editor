import { View } from 'react-native';
import Svg, { Circle, Path, Rect, SvgXml } from 'react-native-svg';
import { EffectType, iconSvg } from '../amp/effects';

/** Ícone do pedal (desenho próprio de assets/icones), proporção 3:4. */
export function PedalIcon({ type, height }: { type: EffectType | undefined; height: number }) {
  const xml = iconSvg(type);
  const width = Math.round((height * 3) / 4);
  if (!xml) return <View style={{ width, height, borderRadius: 6, backgroundColor: '#3A3D43' }} />;
  return <SvgXml xml={xml} width={width} height={height} />;
}

/** Desenho de amplificador para os tipos de AMP (não têm pedal). */
export function AmpIcon({ accent, size }: { accent: string; size: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 44 44">
      <Path d="M16 9V5.5h12V9" fill="none" stroke="#5A5E66" strokeWidth={2} />
      <Rect x={2} y={9} width={40} height={32} rx={4} fill="#25272C" stroke="#4A4E56" />
      <Rect x={2.5} y={9.5} width={39} height={8} rx={3.5} fill="#33363C" />
      {[9, 15, 21, 27].map((x) => (
        <Circle key={x} cx={x} cy={13.5} r={1.7} fill="#C9CCD1" />
      ))}
      <Circle cx={36} cy={13.5} r={1.4} fill={accent} />
      <Rect x={6} y={20.5} width={32} height={17} rx={2} fill="#17181B" />
      <Path d="M8 24.5h28M8 28.5h28M8 32.5h28" stroke="#24262A" strokeWidth={1.2} />
      <Rect x={15} y={34} width={14} height={2} rx={1} fill={accent} />
    </Svg>
  );
}

export const AMP_ACCENTS = ['#C08A4A', '#58A6FF', '#E8B500', '#F0883E', '#E5534B', '#A0673A'];
