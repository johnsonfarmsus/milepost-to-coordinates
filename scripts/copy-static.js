#!/usr/bin/env node
// Copies the assets that `next build` leaves outside the standalone tree
// when `output: 'standalone'` is set. Without these, the standalone server
// boots fine but every /_next/static/* request 404s.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const standalone = path.join(root, '.next', 'standalone');

const copies = [
  { from: path.join(root, '.next', 'static'), to: path.join(standalone, '.next', 'static'), required: true },
  { from: path.join(root, 'public'), to: path.join(standalone, 'public'), required: false },
];

for (const { from, to, required } of copies) {
  if (!fs.existsSync(from)) {
    if (required) {
      console.error(`[copy-static] missing required source: ${from}`);
      process.exit(1);
    }
    console.log(`[copy-static] skipping (not present): ${from}`);
    continue;
  }
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true });
  console.log(`[copy-static] copied ${path.relative(root, from)} -> ${path.relative(root, to)}`);
}

// Next.js's `output: 'standalone'` copies local .env* files into the
// standalone tree. On a deploy, the runtime would then load our dev-only
// DATABASE_URL=file:./dev.db and silently shadow whatever the publish host
// has set. Strip them so the prod env var wins.
for (const entry of fs.readdirSync(standalone)) {
  if (entry === '.env' || entry.startsWith('.env.')) {
    fs.rmSync(path.join(standalone, entry), { force: true });
    console.log(`[copy-static] removed bundled ${entry} from standalone`);
  }
}
