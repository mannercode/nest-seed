/** @type {import('next').NextConfig} */
const nextConfig = { output: 'standalone' }

if (process.env.WEB_COVERAGE === '1') {
    nextConfig.turbopack = {
        rules: {
            '*.{ts,tsx}': {
                condition: { all: [{ not: 'foreign' }, { path: /(^|\/)src\// }] },
                loaders: ['./tests/instrumentation/loader.cjs']
            }
        }
    }
}

export default nextConfig
