// Nest CLI의 기본 Rspack 규칙은 builtin:swc-loader를 사용한다.
// 이 프로젝트는 TypeScript compiler가 decorator metadata를 생성하도록 TS 규칙을 통째로 교체한다.
const path = require('node:path')

module.exports = (options) => {
    if (!options.output?.module) throw new Error('API Rspack build requires Nest ESM defaults')
    const entryDir = path.dirname(options.entry)
    const appDir = __dirname
    const tsconfigPath = path.resolve(appDir, 'tsconfig.build.json')
    const typescriptRule = options.module.rules.find((rule) =>
        rule.use?.some((loader) => loader.loader === 'builtin:swc-loader')
    )
    if (!typescriptRule) throw new Error('Nest Rspack TypeScript rule was not found')

    return {
        ...options,
        context: appDir,
        entry: { index: path.resolve(entryDir, 'main.ts') },
        module: {
            ...options.module,
            rules: options.module.rules.map((rule) =>
                rule === typescriptRule
                    ? {
                          ...rule,
                          use: [
                              {
                                  loader: require.resolve('ts-loader'),
                                  options: {
                                      configFile: tsconfigPath,
                                      // transpileOnly의 TypeScript isolated transform은 NodeNext의 package type을
                                      // 읽지 못한다. 번들러 경로만 ESM emit을 명시하고
                                      // 전체 NodeNext 타입 검사는 Nest의 checker에 남겨 둔다.
                                      compilerOptions: {
                                          module: 'ESNext',
                                          moduleResolution: 'Bundler'
                                      },
                                      transpileOnly: true
                                  }
                              }
                          ]
                      }
                    : rule
            )
        },
        resolve: { ...options.resolve, tsConfig: tsconfigPath, plugins: [] },
        output: {
            ...options.output,
            path: path.resolve(appDir, '_output/dist'),
            filename: '[name].js'
        },
        // 번들이 단일 파일이라 소스맵이 없으면 운영 에러 스택이 index.js의 수만 번째 줄로 찍힌다.
        // node --enable-source-maps(Dockerfile CMD)가 이 맵을 읽어 TS 소스 위치로 되돌린다.
        devtool: 'source-map'
    }
}
