const { programVisitor } = require('istanbul-lib-instrument')
const { relative, resolve } = require('node:path')

// Playwright에서 직접 불러오는 라우트도 Next.js와 같은 원본 경로로 집계한다.
module.exports = ({ types }) => ({
    visitor: {
        Program(path, state) {
            const filePath = relative(resolve(__dirname, '../..'), state.filename)
            const visitor = programVisitor(types, filePath)
            visitor.enter(path)
            visitor.exit(path)
        }
    }
})
