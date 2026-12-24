import { copyText } from '../../modules/copyText';
import './styles/ErrorScreen.css';

import React, { useMemo, useState } from 'react';

import { buildErrorReport, ErrorDetails, logError } from '../../modules/errorLog';

/**
 * Full-screen error with a copyable report. Always offers a way out.
 */
export const ErrorScreen: React.FC<{
  details: ErrorDetails;
  backLabel?: string;
  onBack: () => void;
  onRetry?: () => void;
  onDismiss?: () => void;
  dismissLabel?: string;
  zIndex?: number;
}> = ({
  details,
  backLabel = 'Go back',
  onBack,
  onRetry,
  onDismiss,
  dismissLabel = 'Keep waiting',
  zIndex = 100000,
}) => {
  const report = useMemo(() => buildErrorReport(details), [details]);
  const [copied, setCopied] = useState(false);

  const copy = () => {
    const done = () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    };
    copyText(report).then(done, () => {});
  };

  return (
    <div
      className="error-screen"
      style={{ zIndex }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') onBack();
      }}
      role="alertdialog"
      tabIndex={-1}
    >
      <div className="error-screen-box">
        <h2>{details.title}</h2>
        <p className="error-screen-message">{details.message}</p>
        <textarea
          className="error-screen-report"
          readOnly
          value={report}
          onFocus={(e) => e.currentTarget.select()}
        />
        <div className="error-screen-actions">
          <button className="primary" onClick={onBack} autoFocus>
            {backLabel}
          </button>
          {onRetry && <button onClick={onRetry}>Try again</button>}
          {onDismiss && <button onClick={onDismiss}>{dismissLabel}</button>}
          <button onClick={copy}>{copied ? 'Copied!' : 'Copy details'}</button>
        </div>
        <p className="error-screen-hint">
          Press Esc to go back. Paste the copied details when reporting the
          problem.
        </p>
      </div>
    </div>
  );
};

/**
 * Catches rendering errors in its children and shows the error screen
 * instead of a blank/frozen app.
 */
export class ErrorBoundary extends React.Component<
  {
    children: React.ReactNode;
    title?: string;
    backLabel?: string;
    onBack?: () => void;
    context?: Record<string, any>;
  },
  { error: any }
> {
  constructor(props: any) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: any) {
    return { error };
  }

  componentDidCatch(error: any, info: React.ErrorInfo) {
    logError('Render error', error);
    logError('Component stack', info.componentStack);
  }

  reset = () => {
    this.setState({ error: null });
    if (this.props.onBack) this.props.onBack();
    else window.location.reload();
  };

  render() {
    if (this.state.error) {
      return (
        <ErrorScreen
          details={{
            title: this.props.title ?? 'Something went wrong',
            message:
              'This part of the app crashed. You can go back and keep using the app.',
            error: this.state.error,
            context: this.props.context,
          }}
          backLabel={this.props.backLabel ?? 'Reload app'}
          onBack={this.reset}
        />
      );
    }
    return this.props.children;
  }
}

export default ErrorScreen;
