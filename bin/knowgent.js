#!/usr/bin/env node
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 24 || (major === 24 && minor < 14)) {
  console.error(`Knowgent requires Node.js >= 24.14.0 (current: v${process.versions.node}).`);
  console.error('Please upgrade Node.js: https://nodejs.org/');
  process.exit(1);
}

const args = process.argv.slice(2);
const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url));
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));

if (args.includes('-h') || args.includes('--help')) {
  console.log(`Knowgent v${pkg.version} — Local multi-agent teaching workbench

Usage:
  knowgent [options]

Options:
  --port <port>   Port for the local web workbench (default: 4317)
  --data <dir>    Data directory for SQLite & sessions (default: ~/.knowgent/learning)
  --cli           Start the terminal CLI instead of the web workbench
  -v, --version   Show version
  -h, --help      Show help
`);
  process.exit(0);
}

if (args.includes('-v') || args.includes('--version')) {
  console.log(pkg.version);
  process.exit(0);
}

const portIdx = args.indexOf('--port');
if (portIdx !== -1 && args[portIdx + 1]) {
  process.env.TEACHER_PORT = args[portIdx + 1];
}

const dataIdx = args.indexOf('--data');
if (dataIdx !== -1 && args[dataIdx + 1]) {
  process.env.TEACHER_DATA_ROOT = resolve(args[dataIdx + 1]);
} else if (!process.env.TEACHER_DATA_ROOT) {
  const selfPath = fileURLToPath(import.meta.url);
  if (selfPath.includes('node_modules')) {
    process.env.TEACHER_DATA_ROOT = join(homedir(), '.knowgent', 'learning');
  }
}

if (args.includes('--cli')) {
  await import('../src/main.ts');
} else {
  await import('../src/web/main.ts');
}
