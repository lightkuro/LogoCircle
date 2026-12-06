import { Component, type ReactNode } from 'react';

interface Props {
  /** The app's name, as in "LogoCircle hit a problem". */
  app: string;
  /** One line on what is safe. */
  saved: string;
  /** A second way on besides Reload, such as starting without the work that may have caused it. */
  fresh?: { label: string; run: () => void };
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Around each app: when drawing it throws, React would otherwise remove everything and leave a
 * bare, dark page. This says what happened instead, with a way on and the error's own words.
 */
export class CrashGuard extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown): void {
    console.error(error);
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    const { app, saved, fresh } = this.props;
    return (
      <div className="crash" role="alert">
        <h1>{app} hit a problem</h1>
        <p>{saved}</p>
        <div className="crash-actions">
          <button type="button" className="btn" data-variant="primary" data-size="lg" onClick={() => location.reload()}>
            Reload
          </button>
          {fresh && (
            <button type="button" className="btn" data-size="lg" onClick={fresh.run}>
              {fresh.label}
            </button>
          )}
        </div>
        <p className="crash-detail">{error.message || error.name}</p>
      </div>
    );
  }
}
