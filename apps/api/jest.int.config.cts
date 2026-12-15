const base = require('./jest.config.cts');

/**
 * Integration tests: `*.int-spec.ts`, run against this worktree's compose
 * services (`make up`). Run them with `make test-int`.
 */
module.exports = {
  ...base,
  displayName: 'api-int',
  testMatch: ['<rootDir>/src/**/*.int-spec.ts'],
  testPathIgnorePatterns: ['/node_modules/'],
  testTimeout: 30_000,
  coverageDirectory: 'test-output/jest/coverage-int',
};
