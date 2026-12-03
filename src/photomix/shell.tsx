import { lazy, Suspense, useEffect, useState } from 'react';
import { useDocumentAttributes } from '@/store/settings';
import { Segmented, TipProvider } from '@/ui/primitives';
import './shell.css';

/**
 * PhotoCircle Mix (experimental). It was first built twice, independently (A and B), so the two
 * could be compared; Main is the one that carries on, built on B with what was liked in A.
 * Each version is a lazy chunk with one default export:
 *
 *   export default function PhotoMix({ switcher }: { switcher: ReactNode }): ReactNode
 *
 * It fills the whole page and shows `switcher` (the version toggle) somewhere always reachable.
 * The versions live in ./main, ./a and ./b. None imports another.
 */
export type Version = 'main' | 'a' | 'b';
/** Bumped when Main arrived, so everyone starts on it. */
const KEY = 'pm.version.2';

const versions = {
  main: lazy(() => import('./main/mixmain')),
  a: lazy(() => import('./a')),
  b: lazy(() => import('./b')),
};

const isVersion = (v: string | null): v is Version => v === 'main' || v === 'a' || v === 'b';

function initialVersion(): Version {
  const asked = new URLSearchParams(location.search).get('v');
  if (isVersion(asked)) return asked;
  try {
    const kept = localStorage.getItem(KEY);
    return isVersion(kept) ? kept : 'main';
  } catch {
    return 'main';
  }
}

/** The version toggle each version places in its own top bar or menu. */
export function VersionSwitch({ value, onChange }: { value: Version; onChange: (v: Version) => void }) {
  return (
    <div className="pm-switch">
      <Segmented
        label="PhotoCircle Mix version"
        value={value}
        onChange={onChange}
        options={[
          { value: 'main', label: 'Main', tip: 'The main version' },
          { value: 'a', label: 'A', tip: 'Earlier version A, to compare' },
          { value: 'b', label: 'B', tip: 'Earlier version B, to compare' },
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
    // Only the earlier versions show in the address, so Main's stays clean.
    const url = new URL(location.href);
    if (version === 'main') url.searchParams.delete('v');
    else url.searchParams.set('v', version);
    if (url.href !== location.href) history.replaceState(null, '', url);
    document.documentElement.dataset.pmVersion = version;
  }, [version]);
  const View = versions[version];
  return (
    <TipProvider delay={500} closeDelay={0} timeout={400}>
      <Suspense fallback={<div className="pm-loading">Loading PhotoCircle Mix…</div>}>
        <View key={version} switcher={<VersionSwitch value={version} onChange={setVersion} />} />
      </Suspense>
    </TipProvider>
  );
}
