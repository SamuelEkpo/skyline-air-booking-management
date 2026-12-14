// Skyline Air brand mark: stylised jet over three swoosh trails,
// recreated as inline SVG from Samuel's brand reference
// (deep navy / sky / cyan). Used by Header and Footer; standalone
// lockup files live in public/images/logo-*.svg.
import styles from "./brand.module.css";

export function LogoMark({ className }: { className?: string }) {
  return (
    <svg className={className ?? styles.mark} viewBox="0 0 300 190" aria-hidden="true" focusable="false">
      <g fill="none" strokeLinecap="round">
        <path d="M6 86 C76 44 156 30 241 40" stroke="#22B8E6" strokeWidth="15" />
        <path d="M0 112 C70 72 146 58 226 66" stroke="#2E86C9" strokeWidth="13" />
        <path d="M4 136 C64 102 130 88 202 94" stroke="#062C4F" strokeWidth="11" />
      </g>
      <g transform="translate(238 6) rotate(-18) scale(0.62)">
        <path
          d="M0 0 L46 -7 L96 -34 L104 -30 L72 2 L118 4 L126 12 L70 16 L52 34 L42 32 L48 15 L8 12 L-14 22 L-20 16 L-6 6 Z"
          fill="#2E86C9"
        />
      </g>
    </svg>
  );
}

export function Logo({ light = false }: { light?: boolean }) {
  return (
    <span className={`${styles.logo} ${light ? styles.light : ""}`}>
      <LogoMark />
      <span className={styles.wordmark}>
        SKYLINE
        <small>AIR</small>
      </span>
    </span>
  );
}
