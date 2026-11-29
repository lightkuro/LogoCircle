import { lazy, Suspense, useEffect, useState } from 'react';
import { useDocumentAttributes } from '@/store/settings';
import { Segmented, TipProvider } from '@/ui/primitives';
import './shell.css';

/**
 * Photo Mix (experimental) is built twice, independently, so the two can be compared.
 * Each version is a lazy chunk with one default export:
 *
 *   export default function PhotoMix({ switcher }: { switcher: ReactNode }): ReactNode
 *
 * It fills the whole page and shows `switcher` (the A/B toggle) somewhere always reachable.
 * Version A lives in ./a, version B in ./b. Neither imports the other.
 */
export type Version = 'a' | 'b';
const KEY = 'pm.version';

const versions = {
  a: lazy(() => import('./a')),
  b: lazy(() => import('./b')),
};

function initialVersion(): Version {
  const asked = new URLSearchParams(location.search).get('v');
  if (asked === 'a' || asked === 'b') return asked;
  try {
    return localStorage.getItem(KEY) === 'b' ? 'b' : 'a';
  } catch {
    return 'a';
  }
}

/** The A/B toggle each version places in its own top bar or menu. */
export function VersionSwitch({ value, onChange }: { value: Version; onChange: (v: Version) => void }) {
  return (
    <div className="pm-switch">
      <Segmented
        label="Photo Mix version"
        value={value}
        onChange={onChange}
        options={[
          { value: 'a', label: 'A', tip: 'Version A' },
          { value: 'b', label: 'B', tip: 'Version B' },
        ]}
      />
    </div>
  );
}

export function PhotoMixShell() {
  useDocumentAttributes();
  const [version, setVersion] = useState<Version>(initialVersion);
  useEffect(() => {
    try {
      localStorage.setItem(KEY, version);
    } catch {
      /* private mode */
    }
    const url = new URL(location.href);
    url.searchParams.set('v', version);
    history.replaceState(null, '', url);
    document.documentElement.dataset.pmVersion = version;
  }, [version]);
  const View = versions[version];
  return (
    <TipProvider delay={500} closeDelay={0} timeout={400}>
      <Suspense fallback={<div className="pm-loading">Loading Photo Mix…</div>}>
        <View key={version} switcher={<VersionSwitch value={version} onChange={setVersion} />} />
      </Suspense>
    </TipProvider>
  );
}
