import { Component, type ErrorInfo, type ReactNode } from 'react';
import { reportError, useErrors } from '../state/errors';

interface Props {
  /** Name shown on the error card and logged with the error. */
  label: string;
  children: ReactNode;
}

/** Catches render errors in one part of the UI so the rest of the app keeps working. */
export class ErrorBoundary extends Component<Props, { error: Error | null; key: number }> {
  state = { error: null as Error | null, key: 0 };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportError(this.props.label, Object.assign(error, { stack: `${error.stack ?? ''}\n${info.componentStack ?? ''}` }), true);
  }

  render() {
    if (!this.state.error) return <div key={this.state.key} className="contents">{this.props.children}</div>;
    return (
      <div role="alert" className="m-3 rounded-lg border border-rose-800 bg-rose-950/60 p-3 text-xs text-rose-100">
        <div className="mb-1 text-sm font-semibold">The {this.props.label} hit an error</div>
        <p className="mb-2 font-mono text-[11px] text-rose-200">{this.state.error.message}</p>
        <p className="mb-2 text-rose-300">The rest of the app is still working. Your settings are saved.</p>
        <div className="flex gap-2">
          <button className="rounded bg-rose-800 px-2 py-1 hover:bg-rose-700" onClick={() => { useErrors.setState({ crashed: null }); this.setState({ error: null, key: this.state.key + 1 }); }}>
            Try again
          </button>
          <button className="rounded bg-zinc-800 px-2 py-1 hover:bg-zinc-700" onClick={() => location.reload()}>
            Reload page
          </button>
        </div>
      </div>
    );
  }
}
