const { createCoverageMap } = require('istanbul-lib-coverage')
const { createContext } = require('istanbul-lib-report')
const { create } = require('istanbul-reports')
const { globSync, readFileSync, rmSync } = require('node:fs')
const { resolve } = require('node:path')
const { instrument } = require('./loader.cjs')

const rawDir = resolve(process.env.WEB_COVERAGE_DIR)
process.chdir(resolve(__dirname, '../..'))
const coverageMap = createCoverageMap({})

// 테스트에서 한 번도 불러오지 않은 파일도 분모에 포함한다.
for (const filePath of globSync('src/**/*.{ts,tsx}', { exclude: ['**/*.d.ts'] })) {
    const { coverage } = instrument(readFileSync(filePath, 'utf8'), resolve(filePath))
    coverageMap.addFileCoverage(coverage)
}
for (const filePath of globSync('*.json', { cwd: rawDir })) {
    coverageMap.merge(JSON.parse(readFileSync(resolve(rawDir, filePath), 'utf8')))
}

const reportDir = '_output/coverage'
rmSync(reportDir, { recursive: true, force: true })
const context = createContext({ dir: reportDir, coverageMap })
for (const reporter of ['lcov', 'text-summary']) create(reporter).execute(context)
