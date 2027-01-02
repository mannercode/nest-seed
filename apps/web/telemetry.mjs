import { createRequire } from 'node:module'
import { hostname } from 'node:os'
import { context, logs, metrics } from '@opentelemetry/api'
import { getRPCMetadata, W3CTraceContextPropagator } from '@opentelemetry/core'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto'
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http'
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { NodeSDK } from '@opentelemetry/sdk-node'

const {
    OTEL_SERVICE_NAME: service,
    OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
    RELEASE_VERSION: version
} = process.env
if (!service || !endpoint)
    throw new Error(
        'Set OTEL_SERVICE_NAME and OTEL_EXPORTER_OTLP_ENDPOINT before enabling telemetry'
    )

const allowedAttributes = new Set([
    'http.request.method',
    'http.response.status_code',
    'http.route',
    'db.system.name',
    'db.operation.name',
    'db.collection.name',
    'error.type'
])

function filterSpan(span) {
    const attributes = Object.fromEntries(
        Object.entries(span.attributes).filter(([key]) => allowedAttributes.has(key))
    )
    return {
        ...span,
        spanContext: () => span.spanContext(),
        name:
            attributes['db.operation.name'] ??
            attributes['http.request.method'] ??
            span.instrumentationScope.name,
        resource: span.resource,
        instrumentationScope: span.instrumentationScope,
        parentSpanContext: span.parentSpanContext,
        duration: span.duration,
        status: { code: span.status.code },
        attributes,
        events: [],
        links: []
    }
}

class WebTraceExporter extends OTLPTraceExporter {
    export(spans, done) {
        super.export(spans.map(filterSpan), done)
    }
}

function routeForPath(path) {
    if (path.startsWith('/api/')) return '/api/*'
    if (path === '/storage') return '/storage'
    return 'other'
}

const http = new HttpInstrumentation({
    responseHook(_span, response) {
        const request = response.req
        if (!request || !response.setHeader) return

        if (version) response.setHeader('X-Nest-Release', version)
        const path = request.url.split('?')[0]
        const route = routeForPath(path)
        const metadata = getRPCMetadata(context.active())
        if (metadata) metadata.route = route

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

const sdk = new NodeSDK({
    autoDetectResources: false,
    resource: resourceFromAttributes({
        'service.name': service,
        'service.instance.id': hostname(),
        'service.version': version
    }),
    textMapPropagator: new W3CTraceContextPropagator(),
    traceExporter: new WebTraceExporter(),
    instrumentations: [http, new UndiciInstrumentation({ requireParentforSpans: true })]
})
sdk.start()
createRequire(import.meta.url)('node:http')

const logger = logs.getLogger('nest')
const meter = metrics.getMeter('nest')
const uploadFailures = meter.createCounter('nest.upload.failures')
let lastTime = performance.now()
let lastCpu = process.cpuUsage()
meter.createObservableGauge('nest.process.cpu').addCallback((result) => {
    const now = performance.now()
    const cpu = process.cpuUsage()
    const cpuUs = cpu.user + cpu.system - lastCpu.user - lastCpu.system
    const elapsedUs = (now - lastTime) * 1000
    result.observe(cpuUs / elapsedUs)
    lastCpu = cpu
    lastTime = now
})
meter.createObservableGauge('nest.process.memory').addCallback((result) => {
    result.observe(process.memoryUsage.rss())
})

export async function shutdown() {
    process.removeListener('beforeExit', shutdown)
    await sdk.shutdown()
}
process.once('beforeExit', shutdown)
