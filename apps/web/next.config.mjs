import { PHASE_DEVELOPMENT_SERVER } from 'next/constants.js'

/** @type {import('next').NextConfig} */
const nextConfig = { output: 'standalone' }

if (process.env.WEB_COVERAGE === '1') {
    nextConfig.turbopack = {
        rules: {
            '*.{ts,tsx}': {
                condition: { all: [{ not: 'foreign' }, { path: /(^|\/)apps\/web\/src\// }] },
                loaders: ['./tests/instrumentation/loader.cjs']
            }
        }
    }
}

export default async function config(phase) {
    if (phase === PHASE_DEVELOPMENT_SERVER) await import('@mannercode/telemetry/telemetry.mjs')
    return nextConfig
}
