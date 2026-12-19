const { createInstrumenter } = require('istanbul-lib-instrument')
const { relative, resolve } = require('node:path')

const webDir = resolve(__dirname, '../..')

function instrument(source, filePath) {
    const instrumenter = createInstrumenter({
        esModules: true,
        parserPlugins: ['typescript', 'jsx'],
        coverageGlobalScope: 'globalThis',
        coverageGlobalScopeFunc: false
    })
    const code = instrumenter.instrumentSync(source, relative(webDir, filePath))
    return { code, coverage: instrumenter.lastFileCoverage() }
}

module.exports = function (source) {
    return instrument(source, this.resourcePath).code
}
module.exports.instrument = instrument
