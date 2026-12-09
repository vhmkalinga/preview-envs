import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Preview state, persisted as one JSON file on a PersistentVolume. The
 * controller runs as a single replica, and a few hundred previews is well within
 * what a JSON file handles, so this avoids running a database for the platform
 * itself. Writes go to a temp file and are renamed, so a crash never leaves a
 * half-written file.
 */
export class JsonStore {
  constructor(dir) {
    this.dir = dir;
    this.file = dir ? join(dir, 'previews.json') : null;
    this.previews = {};
    if (this.file && existsSync(this.file)) {
      this.previews = JSON.parse(readFileSync(this.file, 'utf8')).previews ?? {};
    }
  }

  static key(repo, number) {
    return `${repo}#${number}`;
  }

  get(repo, number) {
    return this.previews[JsonStore.key(repo, number)] ?? null;
  }

  put(preview) {
    this.previews[JsonStore.key(preview.repo, preview.number)] = preview;
    this.#flush();
    return preview;
  }

  all() {
    return Object.values(this.previews);
  }

  #flush() {
    if (!this.file) return; // in-memory mode (tests)
    mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, previews: this.previews }, null, 2));
    renameSync(tmp, this.file);
  }
}
