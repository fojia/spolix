#!/usr/bin/env node
/**
 * Guards the Dockerfile workspace COPY list: every workspace package's package.json must be
 * copied before `pnpm install`, or the package is invisible to the workspace at install time
 * and its dependencies are missing from the image (this exact mistake broke the v0.4.0 build).
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const workspace = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8');
const dockerfile = readFileSync(join(root, 'Dockerfile'), 'utf8');

// Package globs are the `- entry` lines of the top-level `packages:` list.
const globs = [];
let inPackages = false;
for (const line of workspace.split('\n')) {
  if (/^\S/.test(line)) inPackages = line.startsWith('packages:');
  else if (inPackages) {
    const entry = line.match(/^\s+- (\S+)\s*$/);
    if (entry) globs.push(entry[1]);
  }
}
if (!globs.length) {
  console.error('check-dockerfile: no package globs found in pnpm-workspace.yaml');
  process.exit(1);
}

const dirs = [];
for (const glob of globs) {
  if (glob.endsWith('/*')) {
    const parent = join(root, glob.slice(0, -2));
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      if (entry.isDirectory()) dirs.push(join(glob.slice(0, -2), entry.name));
    }
  } else {
    dirs.push(glob);
  }
}

// Only COPYs before the install line matter; later COPYs are too late.
const installAt = dockerfile.search(/^RUN.*pnpm install/m);
const before = installAt === -1 ? dockerfile : dockerfile.slice(0, installAt);

const missing = [];
for (const dir of dirs) {
  if (!existsSync(join(root, dir, 'package.json'))) continue;
  if (!before.includes(`COPY ${dir}/package.json `)) missing.push(dir);
}

if (missing.length) {
  console.error('check-dockerfile: workspace packages missing from the Dockerfile COPY list:');
  for (const dir of missing) {
    console.error(`  ${dir}  — add:  COPY ${dir}/package.json ${dir}/`);
  }
  process.exit(1);
}
console.log(`check-dockerfile: all ${dirs.length} workspace packages are copied before pnpm install`);
