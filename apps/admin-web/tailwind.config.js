/** Shared Tailwind entry for every app; ui-kit owns component classes. */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}', '../../packages/ui-kit/src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: 'var(--rms-bg)',
        surface: 'var(--rms-surface)',
        surface2: 'var(--rms-surface-2)',
        line: 'var(--rms-line)',
        ink: 'var(--rms-text)',
        muted: 'var(--rms-muted)',
        accent: 'var(--rms-accent)',
        ok: 'var(--rms-ok)',
        warn: 'var(--rms-warn)',
        danger: 'var(--rms-danger)',
      },
      fontFamily: {
        display: 'var(--rms-display)',
        sans: 'var(--rms-font)',
        mono: 'var(--rms-mono)',
      },
    },
  },
  plugins: [],
};
