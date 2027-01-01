import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { createEmptyHistoryStore, normalizeHistoryStore } from '../core/history';
import type { HistoryStore } from '../core/types';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Reads and writes the per-workspace history file. Writes are serialized and use a temporary file. */
export class HistoryFileStore {
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string | undefined) {}

  get persistent(): boolean {
    return Boolean(this.filePath);
  }

  /** Returns the saved store, or an empty store with an error message when the file cannot be read. Never throws. */
  async load(): Promise<{ store: HistoryStore; error?: string }> {
    if (!this.filePath) {
      return { store: createEmptyHistoryStore() };
    }
    try {
      const content = await fs.readFile(this.filePath, 'utf8');
      return { store: normalizeHistoryStore(JSON.parse(content)) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { store: createEmptyHistoryStore() };
      }
      return {
        store: createEmptyHistoryStore(),
        error: `Could not read ${path.basename(this.filePath)}: ${errorText(error)}`,
      };
    }
  }

  /** Saves the store and returns an error message when the write fails. Never throws. */
  async save(store: HistoryStore): Promise<string | undefined> {
    if (!this.filePath) {
      return undefined;
    }
    const target = this.filePath;
    const content = `${JSON.stringify(store, null, 2)}\n`;
    const write = async (): Promise<void> => {
      await fs.mkdir(path.dirname(target), { recursive: true });
      const temporary = `${target}.tmp`;
      await fs.writeFile(temporary, content, 'utf8');
      await fs.rename(temporary, target);
    };
    this.queue = this.queue.catch(() => undefined).then(write);
    try {
      await this.queue;
      return undefined;
    } catch (error) {
      return `Could not save ${path.basename(target)}: ${errorText(error)}`;
    }
  }
}
