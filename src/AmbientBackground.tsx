import { memo, useEffect, useRef } from 'react';
import type { UI } from './Workspace';
import './ambient.css';

// Stable positions keep the sky still when the workspace re-renders.
const sky = Array.from({ length: 108 }, (_, i) => {
  const x = (i * 743 + 19) % 1200;
  const y = (i * i * 31 + 197 * i + 13) % 800;
  return i % 13 === 0
    ? <path key={i} transform={`translate(${x} ${y})`} d="M0 -5Q.4 -.5 4 0Q.4 .5 0 5Q-.4 .5 -4 0Q-.4 -.5 0 -5"/>
    : <circle key={i} cx={x} cy={y} r={0.65 + (i % 4) * 0.3}/>;
});

export const AmbientBackground = memo(function AmbientBackground({ effect }: { effect: UI['motion'] }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (effect === 'off') return;
    const sync = () => host.current?.toggleAttribute('data-paused', document.hidden || !document.hasFocus());
    sync();
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('blur', sync);
    window.addEventListener('focus', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('blur', sync);
      window.removeEventListener('focus', sync);
    };
  }, [effect]);
  if (effect === 'off') return null;
  return (
    <div ref={host} className="ambient" aria-hidden="true">
      {effect === 'aurora' || effect === 'clouds' ? <div className={'ambient-sky '+effect}/> : effect === 'stars' ? (
        <svg className="ambient-stars" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice">
          <g>{sky.slice(0, 54)}</g>
          <g>{sky.slice(54)}</g>
        </svg>
      ) : (
        [0, 1].map((i) => (
          <svg className="ambient-wave" key={i} viewBox="0 0 1200 160" preserveAspectRatio="none">
            <path fill="currentColor" opacity=".08" d="M0 65 Q200 5 400 65 T800 65 T1200 65 V160 H0Z"/>
            <path fill="currentColor" opacity=".06" d="M0 75 Q200 150 400 75 T800 75 T1200 75 V160 H0Z"/>
            <g fill="none" stroke="currentColor" strokeWidth="1">
              <path opacity=".28" d="M0 65 Q200 5 400 65 T800 65 T1200 65"/>
              <path opacity=".16" d="M0 57 Q200 0 400 57 T800 57 T1200 57"/>
              <path opacity=".22" d="M0 75 Q200 150 400 75 T800 75 T1200 75"/>
            </g>
          </svg>
        ))
      )}
    </div>
  );
});
