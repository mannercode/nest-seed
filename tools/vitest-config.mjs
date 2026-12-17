import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'

import ts from 'typescript'

const TYPESCRIPT_FILE = /\.[cm]?tsx?$/
const DECLARATION_FILE = /\.d\.[cm]?ts$/

export function createTypeScriptTransform(tsconfigPath) {
    const configFile = ts.readConfigFile(tsconfigPath, (path) => readFileSync(path, 'utf8'))
    if (configFile.error) throw new Error(ts.formatDiagnostics([configFile.error], diagnosticHost))

    const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, dirname(tsconfigPath))
    if (parsed.errors.length > 0) {
        throw new Error(ts.formatDiagnostics(parsed.errors, diagnosticHost))
    }

    const compilerOptions = {
        ...parsed.options,
        declaration: false,
        declarationMap: false,
        emitDecoratorMetadata: true,
        experimentalDecorators: true,
        inlineSources: true,
        isolatedModules: true,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        noEmit: false,
        sourceMap: true
    }

    return {
        name: 'nest-typescript-transform',
        enforce: 'pre',
        // Vitest가 패키지의 소스 파일을 찾도록 환경별 모듈 탐색 조건에 tsconfig의 customConditions를 추가한다.
        configEnvironment() {
            const conditions = parsed.options.customConditions
            if (conditions) return { resolve: { conditions } }
        },
        transform(source, id) {
            const fileName = id.split('?')[0]
            if (
                !fileName ||
                fileName.includes('/node_modules/') ||
                !TYPESCRIPT_FILE.test(fileName) ||
                DECLARATION_FILE.test(fileName)
            ) {
                return undefined
            }

            const result = ts.transpileModule(source, {
                compilerOptions,
                fileName,
                reportDiagnostics: true,
                transformers: { after: [ignoreGeneratedDecoratorMetadataFallbacks] }
            })
            const errors = (result.diagnostics ?? []).filter(
                (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error
            )
            if (errors.length > 0) throw new Error(ts.formatDiagnostics(errors, diagnosticHost))

            const map = result.sourceMapText ? JSON.parse(result.sourceMapText) : undefined
            if (map) map.sources = [fileName]

            return { code: result.outputText.replace(/\n?\/\/# sourceMappingURL=.*$/u, ''), map }
        }
    }
}

// TypeScript가 데코레이터 메타데이터에 추가한 분기만 커버리지에서 제외한다.
function ignoreGeneratedDecoratorMetadataFallbacks(context) {
    const visit = (node) => {
        const visited = ts.visitEachChild(node, visit, context)
        if (!isGeneratedDecoratorMetadataFallback(visited)) return visited

        return ts.addSyntheticLeadingComment(
            visited,
            ts.SyntaxKind.MultiLineCommentTrivia,
            ' v8 ignore next -- @preserve ',
            false
        )
    }
    return (sourceFile) => ts.visitNode(sourceFile, visit)
}

function isGeneratedDecoratorMetadataFallback(node) {
    if (
        node.pos >= 0 ||
        !ts.isConditionalExpression(node) ||
        !ts.isIdentifier(node.whenTrue) ||
        !ts.isIdentifier(node.whenFalse) ||
        node.whenFalse.text !== 'Object'
    ) {
        return false
    }

    const condition = node.condition
    if (
        !ts.isBinaryExpression(condition) ||
        condition.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
        !ts.isTypeOfExpression(condition.left) ||
        !ts.isStringLiteral(condition.right) ||
        condition.right.text !== 'function' ||
        !ts.isParenthesizedExpression(condition.left.expression)
    ) {
        return false
    }

    const assignment = condition.left.expression.expression
    if (
        !ts.isBinaryExpression(assignment) ||
        assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isIdentifier(assignment.left) ||
        assignment.left.text !== node.whenTrue.text ||
        !ts.isBinaryExpression(assignment.right) ||
        assignment.right.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken
    ) {
        return false
    }

    const definedCheck = assignment.right.left
    return (
        ts.isBinaryExpression(definedCheck) &&
        definedCheck.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken &&
        ts.isTypeOfExpression(definedCheck.left) &&
        ts.isStringLiteral(definedCheck.right) &&
        definedCheck.right.text === 'undefined'
    )
}

export function createVitestBase({ tsconfigPath }) {
    return {
        // Nest DI에 필요한 데코레이터 메타데이터를 보존하려고 TypeScript로 변환한다.
        oxc: false,
        plugins: [createTypeScriptTransform(tsconfigPath)],
        test: {
            globals: true,
            hookTimeout: 60_000,
            include: ['src/**/__tests__/**/*.spec.ts'],
            mockReset: true,
            reporters: ['tree'],
            restoreMocks: true,
            sequence: { hooks: 'list', setupFiles: 'list' },
            teardownTimeout: 60_000,
            testTimeout: 60_000
        }
    }
}

const diagnosticHost = {
    getCanonicalFileName: (fileName) => fileName,
    getCurrentDirectory: () => process.cwd(),
    getNewLine: () => '\n'
}
