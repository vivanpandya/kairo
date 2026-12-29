'use client';

import { useId } from 'react';

export type KairoHaloState = 'idle' | 'waiting' | 'streaming' | 'static';

interface KairoHaloProps {
  size?: number;
  state?: KairoHaloState;
  className?: string;
  decorative?: boolean;
}

/**
 * Original Kairo visual mark: two overlapping tapered ribbons looping into an
 * asymmetrical halo with an explicit over/under crossing and soft glow.
 */
export function KairoHalo({
  size = 40,
  state = 'static',
  className = '',
  decorative = true,
}: KairoHaloProps) {
  const uid = useId().replace(/:/g, '');
  const backGradId = `kairo-back-${uid}`;
  const frontGradId = `kairo-front-${uid}`;
  const glintGradId = `kairo-glint-${uid}`;
  const wrapperAnim =
    state === 'idle' ? 'kairo-halo-idle' : state === 'waiting' ? 'kairo-halo-waiting' : '';

  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center ${className}`}
      style={{ width: size, height: size }}
      aria-hidden={decorative ? true : undefined}
    >
      {size >= 36 ? (
        <span
          className="pointer-events-none absolute inset-0 rounded-full blur-xl"
          style={{
            background: 'radial-gradient(circle, var(--halo-glow) 0%, transparent 70%)',
          }}
        />
      ) : null}
      <svg
        width={size}
        height={size}
        viewBox="0 0 64 64"
        fill="none"
        className={`relative ${wrapperAnim}`}
        aria-hidden="true"
      >
        <defs>
          <linearGradient
            id={backGradId}
            x1="8"
            y1="54"
            x2="54"
            y2="10"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="var(--halo-deep)" />
            <stop offset="55%" stopColor="var(--halo-violet)" />
            <stop offset="100%" stopColor="var(--halo-highlight)" />
          </linearGradient>
          <linearGradient
            id={frontGradId}
            x1="12"
            y1="12"
            x2="56"
            y2="50"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="var(--halo-highlight)" />
            <stop offset="52%" stopColor="var(--accent)" />
            <stop offset="100%" stopColor="var(--halo-deep)" />
          </linearGradient>
          <linearGradient
            id={glintGradId}
            x1="12"
            y1="12"
            x2="52"
            y2="52"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0" />
            <stop offset="50%" stopColor="#FFFFFF" stopOpacity="0.95" />
            <stop offset="100%" stopColor="var(--halo-highlight)" stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* Back ribbon passing underneath */}
        <path
          d="M18 42C10.5 33.5 14 17.5 28 12.5C39.5 8.5 52 15 51 28C50 37 41.5 43 32 41.5C24.5 40.3 19.5 35 19.5 28.5"
          stroke={`url(#${backGradId})`}
          strokeWidth="6.2"
          strokeLinecap="round"
          opacity="0.9"
        />

        {/* Subtle canvas cutout so the front ribbon clearly crosses in front */}
        <path
          d="M46 19.5C53.5 29 49 46.5 34 51.5C22 55.5 11.5 47 13.5 35.5C15 27.5 23.5 22 33.5 23.5C40.5 24.5 45 29.5 44.5 36"
          stroke="var(--canvas)"
          strokeWidth="10"
          strokeLinecap="round"
        />

        {/* Front ribbon with crisp inner highlight */}
        <path
          d="M46 19.5C53.5 29 49 46.5 34 51.5C22 55.5 11.5 47 13.5 35.5C15 27.5 23.5 22 33.5 23.5C40.5 24.5 45 29.5 44.5 36"
          stroke={`url(#${frontGradId})`}
          strokeWidth="5.8"
          strokeLinecap="round"
        />

        {/* Crisp inner edge line */}
        <path
          d="M45.5 21C51.5 29.2 47.4 44.4 33.6 49.2C23.4 52.6 14.8 45.6 16.4 36"
          stroke="rgba(255,255,255,0.45)"
          strokeWidth="1.2"
          strokeLinecap="round"
        />

        {/* Moving glint shown strictly while streaming */}
        {state === 'streaming' ? (
          <path
            d="M46 19.5C53.5 29 49 46.5 34 51.5C22 55.5 11.5 47 13.5 35.5C15 27.5 23.5 22 33.5 23.5C40.5 24.5 45 29.5 44.5 36"
            stroke={`url(#${glintGradId})`}
            strokeWidth="3.2"
            strokeLinecap="round"
            className="kairo-halo-glint"
          />
        ) : null}
      </svg>
    </span>
  );
}
