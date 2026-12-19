const { subscribe } = require('node:diagnostics_channel')
const { renameSync, writeFileSync } = require('node:fs')

// 실패한 테스트의 서버를 종료하지 않고 마지막 응답까지의 누적값을 읽는다.
const reportPath = process.env.WEB_SERVER_COVERAGE_PATH
subscribe('http.server.response.finish', () => {
    writeFileSync(reportPath + '.tmp', JSON.stringify(globalThis.__coverage__ ?? {}))
    renameSync(reportPath + '.tmp', reportPath)
})
