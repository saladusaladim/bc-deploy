import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { DashboardState, HostToWebviewMessage, WebviewToHostMessage } from '../core/types';
import { App } from './App';
import './styles.css';

declare function acquireVsCodeApi(): {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
};

function WebviewRoot(): ReactNode {
  const [state, setState] = useState<DashboardState | null>(null);
  const [mode, setMode] = useState<'view' | 'panel'>('panel');
  const vscode = acquireVsCodeApi();

  useEffect(() => {
    const onMessage = (event: MessageEvent<HostToWebviewMessage>): void => {
      const message = event.data;
      if (message && message.type === 'state') {
        setState(message.state);
        setMode(message.mode);
      }
    };
    window.addEventListener('message', onMessage);
    vscode.postMessage({ type: 'ready' } satisfies WebviewToHostMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [vscode]);

  const post = useCallback(
    (message: WebviewToHostMessage): void => {
      vscode.postMessage(message);
    },
    [vscode],
  );

  return <App state={state} mode={mode} post={post} />;
}

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(<WebviewRoot />);
}
