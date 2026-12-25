'use client';

import {useEffect, useId, useRef, useState} from 'react';
import {mingyueToast} from './mingyue-motion';
import {playMingyueSound} from './mingyue-sound';

type Figure = {id: number; x: number; y: number};
type CraneSource = 'click' | 'pointer' | 'ambient';
type Crane = {id: number; westbound: boolean; source: CraneSource};

const foreground = [
  'button, a, input, textarea, select, label, summary, [contenteditable], [tabindex]',
  'dialog, [role="dialog"], [role="alertdialog"], article, table, header, nav',
  'h1, h2, h3, h4, h5, h6, p, span, strong, small, dl, li, pre, img, svg, iframe',
  '.sidebar, .workspace-context-card, .panel:not(.patrol-overview), .panel-interactive, .batch-selection, .banner, .patrol-zen-banner, .card, [data-slot="card"]',
].join(', ');

function openSceneryAt(event: MouseEvent) {
  const {clientX, clientY, target} = event;
  const root = document.documentElement;
  return target instanceof Element && !target.closest(foreground)
    && clientX >= 0 && clientX < root.clientWidth && clientY >= 0 && clientY < root.clientHeight
    && !document.querySelector('dialog[open], [aria-modal="true"]:not(dialog):not([hidden])');
}

function inOpenSky(event: MouseEvent) {
  return window.scrollY <= 8 && (event.clientY <= 88 ||
    (event.target instanceof Element && event.target.closest('.patrol-zen-space') !== null));
}

function hits(figure: Element | null, x: number, y: number, padding: number) {
  const box = figure?.getBoundingClientRect();
  return !!box && box.width > 0 && box.height > 0
    && x >= box.left - padding && x <= box.right + padding
    && y >= box.top - padding && y <= box.bottom + padding;
}

function snowBurst(x: number, y: number, petals: number, flakes: number) {
  window.dispatchEvent(new CustomEvent('mingyue:snow-burst', {detail: {x, y, petals, flakes}}));
}

function SnowBoat({lit}: {lit: boolean}) {
  const id = useId();
  return <svg className="scenery-boat-art" viewBox="0 0 177 56" fill="none">
    <defs>
      <linearGradient id={id + '-canopy'} x1="0" x2="0" y1="10" y2="41" gradientUnits="userSpaceOnUse">
        <stop stopColor="#7d8179" /><stop offset="1" stopColor="#323a39" />
      </linearGradient>
      <radialGradient id={id + '-light'}>
        <stop stopColor="#ffebb2" /><stop offset=".33" stopColor="#f6c76c" stopOpacity=".86" />
        <stop offset="1" stopColor="#f1a84a" stopOpacity="0" />
      </radialGradient>
    </defs>
    <path className="scenery-hull-reflection" d="M37 48q49 4 103-3-9 7-47 9z" fill="var(--scenery-water-ink)" />
    <g className="scenery-boat-reflection" stroke="#526d73" strokeLinecap="round">
      <path d="M16 49q49 6 121-1M35 52q35 4 84-1M62 55h37" strokeWidth="1.2" />
      <path d="M5 45q20 4 46 3m78-2q23-1 41-6" strokeWidth=".8" />
    </g>
    <path d="M20 37q53 10 118-1l23-5q-9 10-30 14-58 9-93 0z" fill="#343e3e" />
    <path d="M30 40q56 10 115-3" stroke="#a1a292" strokeWidth="1.2" />
    <path d="M51 40c0-15 11-26 26-27l30-1c12 0 19 9 22 26q-40 6-78 2z" fill={'url(#' + id + '-canopy)'} stroke="#4b5350" />
    <path d="M65 40c1-16 9-26 22-27m-9 28c1-16 8-27 21-28m-8 28c0-15 6-25 16-28" stroke="#a6a28a" strokeOpacity=".64" />
    <path d="M50 33c3-12 13-21 26-22l25-2q16-1 23 12l-7-2-9-5-14 2-9-1-13 3-8 6-7 9z" fill="#e7eeeb" />
    <path d="M103 39q-1-16 7-17 9-1 12 15z" fill={lit ? '#8f633b' : '#313938'} />
    <path d="M36 40 50 29m94 13 21-29" stroke="#69726a" strokeWidth="1.4" strokeLinecap="round" />
    <path d="m35 41-8 8 4-1 8-10" fill="#69726a" />
    <g className="scenery-lantern-rays">
      <ellipse cx="113" cy="33" rx="24" ry="21" fill={'url(#' + id + '-light)'} />
      <rect x="110" y="28" width="6" height="8" rx="1.8" fill="#ffe8a5" stroke="#bf893d" strokeWidth=".7" />
      <path d="M105 47q8 1 20-1m-17 4 14-1m-12 4h8" stroke="#e8ab4c" strokeLinecap="round" />
    </g>
  </svg>;
}

// A distant crane flies with its neck extended and legs trailing. The primaries
// lag the elbow on the upstroke, with a longer glide between pairs of beats.
const wingPoses = {
  glide: 'M43 36 Q38 31 30 30 Q23 30 13 33 L19 29 L14 30 Q23 25 34 25 Q47 26 56 34 Z',
  lift: 'M43 36 Q38 22 30 16 Q23 12 14 8 L19 8 L14 4 Q26 6 37 12 Q48 19 56 34 Z',
  down: 'M43 36 Q41 48 33 56 Q26 61 17 62 L22 64 L17 66 Q31 67 40 60 Q51 51 56 34 Z',
  fold: 'M43 36 Q40 30 31 35 Q23 38 16 43 L22 42 L18 46 Q31 42 37 40 Q48 37 56 34 Z',
};
const wingCycle = [
  wingPoses.glide, wingPoses.lift, wingPoses.down, wingPoses.fold,
  wingPoses.lift, wingPoses.down, wingPoses.fold, wingPoses.glide, wingPoses.glide,
].join(';');

function CraneWing({far}: {far?: boolean}) {
  return <path d={wingPoses.glide} opacity={far ? 0.62 : 1}
    transform={far ? 'translate(25 4) skewX(-24) scale(.8 .88)' : undefined}>
    <animate attributeName="d" dur="3.8s" repeatCount="indefinite"
      keyTimes="0;.09;.19;.26;.34;.45;.53;.61;1" values={wingCycle} />
  </path>;
}

function DistantCrane() {
  return <svg className="scenery-crane-art" viewBox="0 0 100 70" fill="currentColor" aria-hidden="true">
    <CraneWing far />
    <path d="M3 39 L35 35 Q44 29 56 33 Q63 35 77 31 Q81 26 86 31 L100 33 L85 34 Q82 36 78 34
      Q62 40 55 39 Q46 43 35 39 L5 42 L31 38 Z" />
    <CraneWing />
  </svg>;
}

export default function MingyueScenery({paused}: {paused: boolean}) {
  const sky = useRef<HTMLDivElement>(null);
  const boat = useRef<HTMLDivElement>(null);
  const branch = useRef<HTMLDivElement>(null);
  const nextId = useRef(0);
  const press = useRef<{x: number; y: number} | null>(null);
  const [night, setNight] = useState(false);
  const [lantern, setLantern] = useState<boolean>();
  const [hover, setHover] = useState<'boat' | 'branch' | null>(null);
  const [journey, setJourney] = useState({offset: 0, heading: 1});
  const [shake, setShake] = useState(0);
  const [ripples, setRipples] = useState<Figure[]>([]);
  const [cranes, setCranes] = useState<Crane[]>([]);
  const lit = lantern ?? night;

  useEffect(() => {
    const root = document.documentElement;
    const update = () => setNight(root.dataset.mingyuePreset === 'ink-night');
    const observer = new MutationObserver(update);
    update();
    observer.observe(root, {attributes: true, attributeFilter: ['data-mingyue-preset']});
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const toggleLantern = () => {
      const next = !lit;
      setLantern(next);
      mingyueToast({title: next ? '雪舟渔灯已点亮' : '雪舟渔灯已熄灭', tone: 'gold', seal: '舟'});
    };
    window.addEventListener('mingyue:boat-lantern-toggle', toggleLantern);
    return () => window.removeEventListener('mingyue:boat-lantern-toggle', toggleLantern);
  }, [lit]);

  useEffect(() => {
    if (paused) {
      setHover(null);
      setRipples([]);
      setCranes([]);
      return;
    }

    const root = document.documentElement;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let ambientTimer: number | undefined;
    let previousPoint: {x: number; y: number; at: number} | undefined;
    let skyDistance = 0;
    let nextPointerCraneAt = 0;

    function releaseCrane(x: number, source: CraneSource) {
      if (motion.matches || document.hidden || window.scrollY > 8 || !sky.current ||
          document.querySelector('dialog[open]')) return;
      const skyBox = sky.current.getBoundingClientRect();
      const title = document.querySelector('.workbench-masthead .header-left')?.getBoundingClientRect();
      if (!title || skyBox.width < 145 || title.right >= skyBox.left) return;
      const crane = {id: ++nextId.current, westbound: x > root.clientWidth / 2, source};
      setCranes(previous => {
        if (previous.length >= 2 || (source !== 'click' && previous.length)) return previous;
        return [...previous, crane];
      });
    }

    function scheduleAmbientCrane() {
      window.clearTimeout(ambientTimer);
      if (document.hidden || motion.matches) return;
      ambientTimer = window.setTimeout(() => {
        if (document.hidden || motion.matches) return;
        releaseCrane(root.clientWidth * Math.random(), 'ambient');
        scheduleAmbientCrane();
      }, 40000 + Math.random() * 35000);
    }

    function rememberPress(event: PointerEvent) {
      press.current = openSceneryAt(event) && document.getSelection()?.type !== 'Range'
        ? {x: event.clientX, y: event.clientY}
        : null;
    }

    function pointAt(event: PointerEvent) {
      const {clientX: x, clientY: y} = event;
      const open = event.pointerType !== 'touch' && event.buttons === 0 && !document.hidden
        && openSceneryAt(event) && document.getSelection()?.type !== 'Range';
      const target = open
        ? hits(boat.current, x, y, 7) ? 'boat' : hits(branch.current, x, y, 0) ? 'branch' : null
        : null;
      setHover(previous => previous === target ? previous : target);

      if (!open || target || motion.matches || !inOpenSky(event) || y > root.clientHeight * .58) {
        previousPoint = undefined;
        skyDistance = 0;
        return;
      }
      const at = performance.now();
      if (previousPoint && at - previousPoint.at < 400) {
        const distance = Math.hypot(x - previousPoint.x, y - previousPoint.y);
        skyDistance = distance <= 75 ? skyDistance + distance : 0;
      } else {
        skyDistance = 0;
      }
      previousPoint = {x, y, at};
      if (skyDistance < 160 || at < nextPointerCraneAt) return;
      skyDistance = 0;
      nextPointerCraneAt = at + 24000 + Math.random() * 12000;
      releaseCrane(x, 'pointer');
    }

    function clearHover() {
      setHover(null);
      previousPoint = undefined;
      skyDistance = 0;
    }

    function syncVisibility() {
      clearHover();
      if (document.hidden || motion.matches) setCranes([]);
      scheduleAmbientCrane();
    }

    function click(event: MouseEvent) {
      const origin = press.current;
      press.current = null;
      const {clientX: x, clientY: y} = event;
      if (event.button !== 0 || event.detail === 0 || event.defaultPrevented || document.hidden
        || document.getSelection()?.type === 'Range' || !openSceneryAt(event)
        || !origin || Math.hypot(x - origin.x, y - origin.y) > 8) return;

      const id = ++nextId.current;
      const height = root.clientHeight;
      if (boat.current && hits(boat.current, x, y, 7)) {
        const hull = boat.current.getBoundingClientRect();
        window.dispatchEvent(new Event('mingyue:boat-lantern-toggle'));
        playMingyueSound('water');
        setJourney(previous => {
          const heading = previous.offset >= 3 ? -1 : previous.offset <= -2 ? 1 : previous.heading;
          return {offset: previous.offset + heading, heading};
        });
        setRipples(previous => [...previous.slice(-5), {id, x: hull.x + hull.width * .52, y: hull.bottom - 4}]);
      } else if (hits(branch.current, x, y, 0)) {
        playMingyueSound('chime');
        setShake(id);
        snowBurst(x, y, 12, 22);
      } else if (y >= height * .76) {
        playMingyueSound('water');
        setRipples(previous => [...previous.slice(-5), {id, x, y}]);
      } else if (y <= height * .58) {
        playMingyueSound('chime');
        if (inOpenSky(event)) releaseCrane(x, 'click');
        snowBurst(x, y, 0, 9);
      }
    }

    window.addEventListener('pointerdown', rememberPress, {passive: true});
    window.addEventListener('pointermove', pointAt, {passive: true});
    window.addEventListener('pointerover', pointAt, {passive: true});
    window.addEventListener('click', click, {passive: true});
    window.addEventListener('blur', clearHover);
    document.documentElement.addEventListener('pointerleave', clearHover);
    document.addEventListener('visibilitychange', syncVisibility);
    motion.addEventListener('change', syncVisibility);
    scheduleAmbientCrane();
    return () => {
      window.removeEventListener('pointerdown', rememberPress);
      window.removeEventListener('pointermove', pointAt);
      window.removeEventListener('pointerover', pointAt);
      window.removeEventListener('click', click);
      window.removeEventListener('blur', clearHover);
      document.documentElement.removeEventListener('pointerleave', clearHover);
      document.removeEventListener('visibilitychange', syncVisibility);
      motion.removeEventListener('change', syncVisibility);
      window.clearTimeout(ambientTimer);
    };
  }, [paused]);

  return <div className="mingyue-scenery" data-scenery-paused={paused} aria-hidden="true">
    {/* The branches are in the panorama. Keep the snow burst anchored to that part of the scene. */}
    <div key={shake} ref={branch} className="scenery-canopy" data-scenery-branch=""
      data-branch-shaken={shake > 0} onAnimationEnd={() => setShake(0)} />
    <div className="scenery-boat-course" hidden={paused} style={{'--scenery-journey': journey.offset} as React.CSSProperties}>
      <div className="scenery-boat-drift">
        <div ref={boat} className="scenery-boat" data-scenery-boat="" data-boat-lantern={lit ? 'on' : 'off'}
          data-boat-journey={journey.offset} data-boat-hover={hover === 'boat'}>
          <SnowBoat lit={lit} />
        </div>
      </div>
    </div>
    {!paused && <div data-scenery-ripples="">
      {ripples.map(({id, x, y}) => <div key={id} className="scenery-ripple" data-scenery-ripple=""
        style={{left: x, top: y}} onAnimationEnd={() => setRipples(previous => previous.filter(item => item.id !== id))}>
        <i /><i /><i />
      </div>)}
    </div>}
    {!paused && <div ref={sky} data-scenery-cranes="">
      {cranes.map(({id, westbound, source}) => <div key={id} className="scenery-crane" data-scenery-crane={source}
        data-crane-direction={westbound ? 'west' : 'east'}
        onAnimationEnd={event => {
          if (event.target === event.currentTarget) setCranes(previous => previous.filter(item => item.id !== id));
        }}>
        <DistantCrane />
      </div>)}
    </div>}
  </div>;
}
