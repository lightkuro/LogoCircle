import type { ReactNode } from 'react';

/** Photo Mix, version B. Placeholder until it is built. */
export default function PhotoMixB({ switcher }: { switcher: ReactNode }) {
  return (
    <div className="pm-loading">
      <div style={{ display: 'grid', gap: 16, justifyItems: 'center' }}>
        {switcher}
        <span>Version B is on its way.</span>
        <a href="/">Back to LogoCircle</a>
      </div>
    </div>
  );
}
