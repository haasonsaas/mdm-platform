module.exports = {
  testEnvironment: 'node',
  coverageDirectory: 'coverage',
  collectCoverageFrom: [
    '**/*.js',
    '!**/node_modules/**',
    '!**/test/**',
    '!**/coverage/**',
    '!jest.config.js'
  ],
  testMatch: ['**/test/**/*.test.js'],
  testTimeout: 10000,
  verbose: true
};