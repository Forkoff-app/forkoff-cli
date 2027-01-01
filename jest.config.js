const fs = require('fs');
const os = require('os');
const path = require('path');

const testHome = fs.mkdtempSync(path.join(os.tmpdir(), 'forkoff-test-home-'));
process.env.FORKOFF_REAL_HOME = os.homedir();
process.env.HOME = testHome;
process.env.USERPROFILE = testHome;
process.env.APPDATA = path.join(testHome, 'AppData');
process.on('exit', () => fs.rmSync(testHome, { recursive: true, force: true }));

module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  maxWorkers: 1,
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.test.ts'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.d.ts',
    '!src/**/__tests__/**',
  ],
  transform: {
    '^.+\\.ts$': 'ts-jest',
  },
};
