import * as vscode from 'vscode';

/** Removes common secret patterns before text reaches the output channel. */
export function redactSensitiveText(text: string): string {
  return text
    .replace(/(client_secret=)[^&\s]+/gi, '$1[redacted]')
    .replace(/("client_secret"\s*:\s*")[^"]*(")/gi, '$1[redacted]$2')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[redacted]');
}

export class OutputLogger {
  private readonly channel: vscode.OutputChannel;

  constructor() {
    this.channel = vscode.window.createOutputChannel('BC Deploy');
  }

  log(message: string): void {
    const stamp = new Date().toISOString().slice(11, 19);
    const lines = redactSensitiveText(message).split(/\r?\n/);
    for (const line of lines) {
      this.channel.appendLine(`[${stamp}] ${line}`);
    }
  }

  show(): void {
    this.channel.show(true);
  }

  dispose(): void {
    this.channel.dispose();
  }
}
