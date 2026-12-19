import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const files = ['engine.ts', 'contracts.ts', 'db.ts', 'api-handlers.ts', 'seed.ts'];

function toDenoImports(src) {
  return src
    .replaceAll("from './engine'", "from './engine.ts'")
    .replaceAll("from './contracts'", "from './contracts.ts'")
    .replaceAll("from './db'", "from './db.ts'");
}

const checkOnly = process.argv.includes('--check');
let drift = false;

for (const f of files) {
  const srcPath = path.join(root, 'src', f);
  const dstPath = path.join(root, 'supabase', 'functions', '_shared', f);
  const expected = toDenoImports(fs.readFileSync(srcPath, 'utf8'));
  if (checkOnly) {
    const existing = fs.existsSync(dstPath) ? fs.readFileSync(dstPath, 'utf8') : '';
    if (existing !== expected) {
      console.error(`Sync drift detected: src/${f} vs supabase/functions/_shared/${f}`);
      drift = true;
    }
  } else {
    fs.mkdirSync(path.dirname(dstPath), { recursive: true });
    fs.writeFileSync(dstPath, expected, 'utf8');
    console.log(`Synced src/${f} -> supabase/functions/_shared/${f}`);
  }
}

if (checkOnly && drift) process.exit(1);
if (checkOnly) console.log('Shared sync check: PASS');
