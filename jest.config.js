const os = require('os');

// Jest starts one worker per core by default. On the 32-core build box three parallel shards
// used 54 GB and took the machine's sessions down, so cap it. Smaller machines keep the default.
const maxWorkers = Math.min(8, Math.max(1, os.cpus().length - 1));

module.exports = {
  maxWorkers,
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/__tests__'],
  testMatch: ['**/__tests__/**/*.test.ts'],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  transform: {
    '^.+\\.tsx?$': ['ts-jest', {
      tsconfig: {
        module: 'commonjs',
        esModuleInterop: true,
        allowSyntheticDefaultImports: true,
        strict: false,
        skipLibCheck: true,
      },
    }],
  },
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  collectCoverageFrom: [
    'src/**/*.{ts,tsx}',
    '!src/**/*.d.ts',
    '!src/types/**',
  ],
  // Ignore React Native specific modules for unit tests
  modulePathIgnorePatterns: [
    '<rootDir>/node_modules/react-native/',
  ],
};
