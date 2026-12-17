const path = require('node:path')

module.exports = (options) => {
    if (!options.output?.module) throw new Error('API Rspack build requires Nest ESM defaults')
    const entryDir = path.dirname(options.entry)
    const appDir = __dirname
    const tsconfigPath = path.resolve(appDir, 'tsconfig.build.json')
    // Nest가 주입할 생성자 매개변수의 타입을 기록하려고 TypeScript를 쓴다.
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
                                      // transpileOnly에서 NodeNext를 쓰면 import가 require로 바뀐다.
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
        // Dockerfile의 --enable-source-maps가 이 소스맵을 사용한다.
        devtool: 'source-map'
    }
}
