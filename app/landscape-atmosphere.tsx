'use client';

import {memo, useId} from 'react';
import type {SectionId} from './workbench-navigation';
import type {SnowDensity} from './mingyue-snowfall';

export function landscapeForTool(section: SectionId, tool: string) {
  if (['product-tracking', 'product-sync', 'collector'].includes(tool)) return 'station';
  if (['analysis', 'overview', 'data'].includes(tool)) return 'observatory';
  if (section === 'launch') return 'atelier';
  return section === 'maintenance' ? 'court' : 'lake';
}

type Scene = ReturnType<typeof landscapeForTool>;
type Light = [x: number, aboveBottom: number, radius: number];
type Reflection = [x: number, aboveBottom: number, width: number];
type Lighting = {
  haze: number;
  lamps?: Light[];
  reflections?: Reflection[];
};

// All measurements are relative to the bottom edge at a common 1024-unit
// photo width. This keeps the light on the eaves even when the sky is cropped.
const lighting: Record<Scene, Partial<Record<'jade' | 'dawn' | 'snow' | 'night' | 'day', Lighting>>> = {
  lake: {
    night: {
      haze: 229,
      lamps: [[774, 256, 17], [829, 255, 19], [856, 255, 13], [912, 242, 7], [998, 265, 9]],
      reflections: [[774, 177, 8], [829, 169, 10], [856, 176, 6], [912, 186, 5], [998, 172, 7]],
    },
    jade: {haze: 176, reflections: [[690, 156, 39], [792, 133, 26], [882, 150, 32]]},
    dawn: {haze: 186, reflections: [[226, 128, 61], [418, 158, 24], [787, 149, 31]]},
    snow: {haze: 121, lamps: [[730, 163, 11], [803, 164, 11]], reflections: [[730, 64, 7], [803, 64, 7], [628, 51, 31]]},
  },
  court: {
    night: {
      haze: 188,
      lamps: [[659, 232, 20], [873, 228, 12], [930, 240, 25]],
      reflections: [[659, 126, 9], [873, 133, 7], [930, 103, 14]],
    },
    jade: {haze: 185, lamps: [[778, 226, 10], [866, 226, 10]], reflections: [[778, 129, 9], [866, 128, 9]]},
    dawn: {haze: 187, lamps: [[842, 223, 14], [923, 223, 14]], reflections: [[842, 136, 10], [923, 135, 9], [218, 113, 52]]},
    snow: {haze: 126, lamps: [[682, 165, 8], [861, 178, 12], [932, 193, 15]]},
  },
  station: {
    day: {haze: 139, lamps: [[896, 189, 11], [965, 202, 16]]},
    night: {haze: 150, lamps: [[735, 179, 13], [843, 199, 20], [886, 204, 20], [998, 190, 13]]},
  },
  observatory: {
    day: {haze: 142},
    night: {haze: 189, lamps: [[764, 216, 10], [793, 145, 12], [937, 153, 16], [977, 205, 17]]},
  },
  atelier: {
    day: {haze: 112},
    night: {haze: 133, lamps: [[988, 131, 38], [852, 197, 9]]},
  },
};

// Each band catches a different face of the wave. The narrow highlights
// travel laterally while the whole reflection stays below the same lantern.
function WaterLight({point, index}: {point: Reflection; index: number}) {
  const [x, height, width] = point;
  return <g transform={`translate(${x} ${342 - height}) scale(${width / 10} 1)`}
    fill="none" stroke="currentColor" strokeLinecap="round">
    <path className="water-glint" style={{animationDelay: `${-index * 1.73}s`}}
      d="M-2 -22h4 M-4 -17h5 M0 -12h4 M-4 -6h8 M-2 1h5 M-6 7h7 M0 12h6 M-4 19h6 M2 25h4" />
    <path className="water-glint water-glint-return" style={{animationDelay: `${-index * 2.31 - 1}s`}}
      d="M-3 -20h2 M-1 -14h5 M-2 -9h4 M-6 -3h9 M0 4h7 M-5 10h8 M2 16h5 M-7 22h7" />
  </g>;
}

export const LandscapeAtmosphere = memo(function LandscapeAtmosphere(
  {scene, density}: {scene: Scene; density: SnowDensity},
) {
  const light = useId();
  const mist = useId();
  if (density === 'calm') return null;

  return <svg className="landscape-air" data-density={density} viewBox="0 0 1024 342" aria-hidden="true">
    <defs>
      <radialGradient id={light}>
        <stop stopColor="#fff4c8" stopOpacity=".94" />
        <stop offset=".18" stopColor="#ffc368" stopOpacity=".77" />
        <stop offset=".48" stopColor="#ff9a38" stopOpacity=".29" />
        <stop offset="1" stopColor="#ff8435" stopOpacity="0" />
      </radialGradient>
      <radialGradient id={mist}>
        <stop stopColor="currentColor" stopOpacity=".92" />
        <stop offset="1" stopColor="currentColor" stopOpacity="0" />
      </radialGradient>
    </defs>
    {Object.entries(lighting[scene]).map(([tone, layer]) =>
      <g key={tone} data-light={tone}>
        <g transform={`translate(0 ${342 - layer.haze})`} fill={`url(#${mist})`}>
          <g className="shore-mist">
            <ellipse cx="492" cy="1" rx="210" ry="9" />
            <ellipse cx="586" cy="-5" rx="120" ry="14" />
            <ellipse cx="713" cy="-2" rx="153" ry="7" />
          </g>
          <g className="shore-mist shore-mist-far">
            <ellipse cx="421" cy="-32" rx="125" ry="13" />
            <ellipse cx="540" cy="-23" rx="176" ry="11" />
          </g>
        </g>
        {layer.lamps?.map(([x, height, radius], index) =>
          <circle key={x} className="eave-light" cx={x} cy={342 - height} r={radius} fill={`url(#${light})`}
            style={{animationDelay: `${-index * 1.91}s`, animationDuration: `${5.6 + index * .77}s`}} />
        )}
        {layer.reflections?.map((point, index) => <WaterLight key={point[0]} point={point} index={index} />)}
      </g>
    )}
  </svg>;
});

