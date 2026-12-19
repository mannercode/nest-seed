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

// 파일이나 필터를 지정한 부분 실행은 실행하지 않은 코드도 보고서에 포함된다.
if (process.argv.length === 2) {
    for (const filePath of coverageMap.files()) {
        const summary = coverageMap.fileCoverageFor(filePath).toSummary()
        for (const metric of ['statements', 'branches', 'functions', 'lines']) {
            const { total, covered } = summary[metric]
            if (covered !== total) {
                console.error(`${filePath} ${metric} ${covered}/${total} (100% 필요)`)
                process.exitCode = 1
            }
        }
    }
}
