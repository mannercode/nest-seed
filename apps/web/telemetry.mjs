import { startTelemetry } from '@mannercode/telemetry'

function routeForPath(path) {
    if (path.startsWith('/api/')) return '/api/*'
    if (path === '/storage') return '/storage'
    return 'other'
}

const version = process.env.RELEASE_VERSION
const { logger, meter, shutdown } = startTelemetry({
    scope: 'nest',
    version,
    onRequest({ request, response, path, setRoute }) {
        if (version) response.setHeader('X-Nest-Release', version)
        const route = routeForPath(path)
        setRoute(route)
        response.once('close', () => {
            if (path === '/storage' && request.method === 'POST' && response.statusCode >= 400) {
                uploadFailures.add(1)
            }
            logger.emit({
                severityText: response.statusCode >= 500 ? 'error' : 'info',
                body: 'web request',
                attributes: {
                    'http.route': route,
                    'http.response.status_code': response.statusCode
                }
            })
        })
    }
})

const uploadFailures = meter.createCounter('nest.upload.failures')

export { shutdown }
