import { useMemo } from "react";

const rnd = (seed: string) => {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 2 ** 32;
  };
};

type Rgb = [number, number, number];
// час, верх неба, горизонт, дальние дома, ближний дом
const SKY: [number, Rgb, Rgb, Rgb, Rgb][] = [
  [0, [9, 13, 32], [30, 34, 66], [16, 20, 42], [33, 24, 30]],
  [5, [16, 22, 52], [70, 58, 92], [26, 28, 56], [42, 31, 38]],
  [7, [74, 96, 148], [248, 170, 128], [84, 80, 112], [92, 60, 58]],
  [9.5, [112, 168, 214], [230, 224, 206], [134, 154, 174], [168, 106, 84]],
  [15, [104, 164, 214], [226, 228, 216], [132, 156, 178], [176, 112, 88]],
  [17.5, [86, 104, 164], [255, 172, 110], [106, 92, 122], [138, 80, 68]],
  [19.5, [34, 38, 86], [196, 98, 96], [50, 46, 82], [72, 45, 52]],
  [22, [13, 18, 42], [44, 42, 78], [20, 24, 48], [40, 29, 36]],
  [24, [9, 13, 32], [30, 34, 66], [16, 20, 42], [33, 24, 30]]
];

function sky(hour: number) {
  const i = Math.max(1, SKY.findIndex(s => s[0] >= hour));
  const a = SKY[i - 1], b = SKY[i];
  const k = (hour - a[0]) / (b[0] - a[0]);
  const mix = (n: 1 | 2 | 3 | 4) => `rgb(${a[n].map((v, j) => Math.round(v + (b[n][j] - v) * k)).join(" ")})`;
  return { top: mix(1), low: mix(2), far: mix(3), near: mix(4) };
}

export const isDark = (hour: number) => hour < 7.5 || hour >= 18;

export interface SceneProps {
  slug: string;
  /** Её местное время, 0..24. */
  hour: number;
  asleep: boolean;
  /** Дома ли она: на работе и учёбе в окне темно. */
  home: boolean;
  online: boolean;
  winter: boolean;
}

/** Её окно в доме напротив. Свет, силуэт и небо говорят о ней быстрее, чем подпись. */
export function Scene({ slug, hour, asleep, home, online, winter }: SceneProps) {
  const c = sky(hour);
  const dark = isDark(hour);
  const lit = home && !asleep;
  const city = useMemo(() => {
    const r = rnd(slug);
    const row = (y: number, min: number, max: number, w: number) => {
      const out: { x: number; y: number; w: number; roof: number; win: { x: number; y: number; p: number; tone: number }[] }[] = [];
      for (let x = -20; x < 820;) {
        const bw = w * (0.7 + r() * 0.9), top = y - min - r() * (max - min);
        const win = [];
        for (let wy = top + 14; wy < 500; wy += 17) for (let wx = x + 8; wx < x + bw - 10; wx += 13) win.push({ x: wx, y: wy, p: r(), tone: r() });
        out.push({ x, y: top, w: bw, roof: r(), win });
        x += bw + (r() < 0.25 ? 10 : 0);
      }
      return out;
    };
    return { far: row(400, 40, 170, 70), snow: Array.from({ length: 46 }, () => ({ x: r() * 800, s: 1.1 + r() * 2.2, d: 9 + r() * 12, o: r() * 20, sway: r() * 40 - 20 })), stars: Array.from({ length: 34 }, () => ({ x: r() * 800, y: r() * 210, s: 0.5 + r() * 0.9, o: 0.3 + r() * 0.6 })) };
  }, [slug]);
  // ночью светятся немногие, вечером почти все
  const awake = !dark ? 0 : hour >= 18 && hour < 23 ? 0.5 : hour >= 23 ? 0.28 : hour < 5 ? 0.09 : 0.25;
  const sun = (hour - 6) / 13, moon = ((hour + 6) % 24) / 12;

  return (
    <svg className="scene" viewBox="0 0 800 520" preserveAspectRatio="xMaxYMid slice" role="img"
      aria-label={asleep ? "В её окне темно, она спит" : !home ? "В её окне темно, она не дома" : online ? "Она сидит на подоконнике с телефоном" : "В её окне горит свет"}>
      <defs>
        <linearGradient id="sky" x2="0" y2="1"><stop offset="0" stopColor={c.top} /><stop offset="0.8" stopColor={c.low} /></linearGradient>
        <radialGradient id="room" cx="0.72" cy="0.3" r="0.95"><stop offset="0" stopColor="#FFE3A6" /><stop offset="0.45" stopColor="#F2A95C" /><stop offset="1" stopColor="#A9552F" /></radialGradient>
        <radialGradient id="spill"><stop offset="0" stopColor="#FFB765" stopOpacity="0.5" /><stop offset="1" stopColor="#FFB765" stopOpacity="0" /></radialGradient>
        <radialGradient id="screen"><stop offset="0" stopColor="#DDF2FF" stopOpacity="0.9" /><stop offset="1" stopColor="#9FD0FF" stopOpacity="0" /></radialGradient>
        <linearGradient id="glass" x2="1" y2="1"><stop offset="0" stopColor={c.top} /><stop offset="1" stopColor={c.low} /></linearGradient>
        <pattern id="brick" width="34" height="18" patternUnits="userSpaceOnUse"><path d="M0 .5H34M0 9.5H34M8 0V9M25 9V18" stroke="#000" strokeOpacity="0.17" /></pattern>
        <clipPath id="pane"><rect x="528" y="128" width="196" height="246" rx="3" /></clipPath>
      </defs>
      <rect width="800" height="520" fill="url(#sky)" />
      {dark && city.stars.map((s, i) => <circle key={i} cx={s.x} cy={s.y} r={s.s} fill="#FFF6E0" opacity={s.o} />)}
      {sun > 0 && sun < 1 && <circle cx={60 + sun * 560} cy={330 - Math.sin(sun * Math.PI) * 250} r="30" fill={dark || hour < 9 ? "#FFD2A0" : "#FFF7DF"} opacity="0.95" />}
      {dark && moon < 1 && <g transform={`translate(${70 + moon * 380} ${190 - Math.sin(moon * Math.PI) * 110})`}><circle r="24" fill="#F6EDD4" /><circle cx="-8" cy="-5" r="5" fill="#DDD0B0" /><circle cx="7" cy="8" r="7" fill="#E3D7B9" /><circle cx="9" cy="-9" r="3" fill="#DDD0B0" /></g>}

      {city.far.map((b, i) => (
        <g key={i}>
          <rect x={b.x} y={b.y} width={b.w} height={520 - b.y} fill={c.far} />
          {b.roof > 0.6 && <path d={`M${b.x + b.w * 0.3} ${b.y}v-22m0 0h9m-9 7h6`} stroke={c.far} strokeWidth="2.5" />}
          {winter && <rect x={b.x - 1} y={b.y - 3} width={b.w + 2} height="5" rx="2.5" fill="#EDF1F6" opacity={dark ? 0.42 : 0.95} />}
          {b.win.filter(w => dark ? w.p < awake : w.p < 0.8).map((w, j) => <rect key={j} x={w.x} y={w.y} width="6" height="9" fill={dark ? (w.tone > 0.8 ? "#BFD9FF" : "#FFCE86") : "#fff"} opacity={dark ? 0.55 + w.tone * 0.4 : 0.2} />)}
        </g>
      ))}

      {/* её дом */}
      <rect x="452" y="36" width="400" height="500" fill={c.near} />
      <rect x="452" y="36" width="400" height="500" fill="url(#brick)" />
      <rect x="440" y="24" width="400" height="17" fill={c.near} /><rect x="440" y="24" width="400" height="17" fill="#000" opacity="0.18" />
      {winter && <path d="M436 26q14-15 40-11t52-3 66 3 60-5 70 4 90-3v14H438z" fill="#F4F6FA" opacity={dark ? 0.72 : 1} />}
      {lit && <ellipse cx="626" cy="250" rx="250" ry="235" fill="url(#spill)" />}

      <g clipPath="url(#pane)">
        <rect x="528" y="128" width="196" height="246" fill={lit ? "url(#room)" : "url(#glass)"} />
        {!lit && <rect x="528" y="128" width="196" height="246" fill="#080a14" opacity={dark ? 0.62 : 0.3} />}
        {!lit && <path d="M528 330 660 128h34L528 374z" fill="#fff" opacity="0.06" />}
        {lit && <>
          <rect x="560" y="150" width="58" height="44" fill="#7F3E26" opacity="0.4" /><path d="M566 188l14-20 11 13 9-9 12 16z" fill="#FFDFA4" opacity="0.55" />
          <path d="M690 128v42" stroke="#5E2D1C" strokeWidth="2" /><path d="M668 188q2-20 22-20t22 20z" fill="#FFF1C9" /><ellipse cx="690" cy="189" rx="22" ry="4" fill="#FFFDF0" />
        </>}
        <path d={`M528 128h34q-6 120-20 246h-14z`} fill={lit ? "#D9743F" : "#1b1a2a"} opacity={lit ? 0.82 : dark ? 0.8 : 0.35} />
        <path d={`M724 128h-26q6 130 14 246h12z`} fill={lit ? "#C9622F" : "#1b1a2a"} opacity={lit ? 0.82 : dark ? 0.8 : 0.35} />

        {lit && online && (
          <g className="sill-girl" stroke="#3A1B1C" fill="none" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="630" cy="284" r="62" fill="url(#screen)" stroke="none" opacity="0.55" />
            <path d="M578 362 582 300" strokeWidth="34" />
            <path d="M584 360 636 312 660 362" strokeWidth="19" /><path d="M660 363h13" strokeWidth="11" />
            <path d="M584 300 604 330 626 297" strokeWidth="10" />
            <path d="M584 288v-14" strokeWidth="13" />
            <ellipse cx="590" cy="256" rx="19" ry="21" fill="#3A1B1C" stroke="none" />
            <path d="M606 246q-2-24-23-23-22 1-23 27-1 28-9 52 18 7 29-3 6-22 5-37 14-1 21-16z" fill="#2A1115" stroke="none" />
            <circle cx="586" cy="226" r="10" fill="#2A1115" stroke="none" />
            <rect x="624" y="282" width="8" height="19" rx="2" transform="rotate(16 628 291)" fill="#EAF7FF" stroke="#2A1115" strokeWidth="1.5" />
          </g>
        )}
        {lit && !online && (
          <g fill="#4A2418">
            <path d="M642 374v-22h30v22z" /><path d="M657 352q-22-8-20-30 16 4 20 22 0-26 15-34 8 20-9 42zM657 350q14-16 27-12-4 14-27 14z" fill="#5D6B2C" />
            <path d="M588 374q-7-30 7-34l3-10 7 8h7l7-8 2 12q12 8 6 32 14-2 11-16" stroke="#4A2418" strokeWidth="5" strokeLinejoin="round" />
          </g>
        )}
      </g>
      <path d="M528 128h196v246H528zM626 128v246M528 196h196" fill="none" stroke={dark ? "#D8CDB8" : "#FBF6EA"} strokeWidth="8" opacity={dark && !lit ? 0.55 : 1} />
      <rect x="512" y="374" width="228" height="13" rx="2" fill={dark ? "#CFC3AC" : "#FBF6EA"} opacity={dark && !lit ? 0.6 : 1} />
      {winter && <path d="M512 375q18-10 44-6t58-3 66 2 60-1v8z" fill="#fff" opacity={dark ? 0.8 : 1} />}
      {winter && (
        <g className={lit ? "garland on" : "garland"}>
          <path d="M520 120q34 26 68 4t68 2 76-6" fill="none" stroke="#1D2A1E" strokeWidth="2.5" />
          {[[532, 128], [552, 133], [574, 128], [594, 121], [616, 126], [640, 129], [662, 126], [688, 124], [712, 121]].map(([x, y], i) =>
            <ellipse key={i} cx={x} cy={y + 5} rx="4" ry="6" fill={["#E8412A", "#C4DC3C", "#FFC94D", "#7CC4FF"][i % 4]} style={{ animationDelay: `${(i % 4) * 0.7}s` }} />)}
        </g>
      )}
      {winter && city.snow.map((f, i) => <circle key={i} className="flake" cx={f.x} cy="-8" r={f.s} fill="#fff" opacity="0.85" style={{ animationDuration: `${f.d}s`, animationDelay: `-${f.o}s`, "--sway": `${f.sway}px` } as React.CSSProperties} />)}
    </svg>
  );
}
