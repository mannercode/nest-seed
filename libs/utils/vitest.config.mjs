import path from 'node:path'
import { defineConfig } from 'vitest/config'
import { createVitestBase } from '@mannercode/tools/vitest-config'

const base = createVitestBase({ tsconfigPath: path.join(import.meta.dirname, 'tsconfig.json') })

export default defineConfig({
    ...base,
    cacheDir: '_output/vite-cache',
    test: {
        ...base.test,
        coverage: {
            provider: 'v8',
            reportsDirectory: '_output/coverage',
            include: ['src/**/*.ts'],
            exclude: ['src/**/__tests__/**', 'src/index.ts'],
            reporter: ['lcov', 'text-summary'],
            reportOnFailure: true,
            thresholds: { 100: true }
        }
    }
})
