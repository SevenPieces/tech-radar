// scripts/lib/output-dir.mjs
// One resolver for the digest directory: $TECH_RADAR_DIR when set and non-empty, else
// output_dir from config/settings.md, resolved literally against the working directory.
// Every CLI derives its omitted default path from this same directory.
import { resolve } from 'node:path';

export class OutputDirError extends Error {
  constructor(message) {
    super(message);
    this.name = 'OutputDirError';
  }
}

export function resolveOutputDir(settings, env = process.env, cwd = process.cwd()) {
  const override = String(env?.TECH_RADAR_DIR ?? '').trim();
  const raw = override !== '' ? override : String(settings?.output_dir ?? '').trim();
  if (raw === '') throw new OutputDirError('output_dir is missing or invalid in config/settings.md');
  return resolve(cwd, raw);
}
