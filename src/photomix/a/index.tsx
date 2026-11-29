import type { ReactNode } from 'react';

/** Photo Mix, version A. Placeholder until it is built. */
export default function PhotoMixA({ switcher }: { switcher: ReactNode }) {
  return (
    <div className="pm-loading">
      <div style={{ display: 'grid', gap: 16, justifyItems: 'center' }}>
        {switcher}
        <span>Version A is on its way.</span>
        <a href="/">Back to LogoCircle</a>
      </div>
    </div>
  );
}
