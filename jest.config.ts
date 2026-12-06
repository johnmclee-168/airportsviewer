import type { Config } from "jest";
import nextJest from "next/jest.js";

// next/jest wires up SWC transforms, CSS/font mocks and .env loading.
const createJestConfig = nextJest({ dir: "./" });

const config: Config = {
  coverageProvider: "v8",
  testEnvironment: "jsdom",
  setupFilesAfterEnv: ["<rootDir>/jest.setup.ts"],
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/src/$1",
  },
  testPathIgnorePatterns: ["<rootDir>/node_modules/", "<rootDir>/.next/"],
  collectCoverageFrom: [
    "src/**/*.{ts,tsx}",
    // The Express mock API's routes; scripts/mock-api-server.mjs only boots it.
    "scripts/mock-api/**/*.mjs",
    "!src/**/*.d.ts",
    "!src/app/layout.tsx",
    "!src/test/**",
    "!src/**/types.ts",
  ],
  // `npm run test:coverage` fails if any category drops below 95%.
  coverageThreshold: {
    global: { statements: 95, branches: 95, functions: 95, lines: 95 },
  },
};

export default createJestConfig(config);
