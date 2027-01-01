const { spawnSync } = require('child_process');

const jest = require.resolve('jest/bin/jest');
const result = spawnSync(process.execPath, [jest, 'e2e/remote-control'], {
  stdio: 'inherit',
  env: { ...process.env, FORKOFF_E2E_CLAUDE: 'real' },
});
process.exit(result.status ?? 1);
