import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

// Tests never inherit deployment credentials. All network clients are mocked.
const files = readdirSync('tests').filter(name => name.endsWith('.test.js')).map(name => `tests/${name}`);
const result = spawnSync(process.execPath, ['--test', ...files], {
  stdio: 'inherit',
  env: { PATH: process.env.PATH },
});
process.exit(result.status ?? 1);
