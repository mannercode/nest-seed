import { channel } from 'node:diagnostics_channel'
import { createRequire } from 'node:module'
import { hostname } from 'node:os'
import { context, logs, metrics, trace } from '@opentelemetry/api'
import { getRPCMetadata, W3CTraceContextPropagator } from '@opentelemetry/core'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto'
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http'
import { MongoDBInstrumentation } from '@opentelemetry/instrumentation-mongodb'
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
    const operation = attributes['db.operation.name'] ?? attributes['http.request.method']
    return {
        ...span,
        spanContext: () => span.spanContext(),
        name:
            operation ?? (span.name === 'TextJob.run' ? span.name : span.instrumentationScope.name),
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

class ApiTraceExporter extends OTLPTraceExporter {
    export(spans, done) {
        super.export(spans.map(filterSpan), done)
    }
}

const http = new HttpInstrumentation({
    ignoreIncomingRequestHook: (req) => /^\/health(?:\/|$)/.test(req.url),
    responseHook(_span, response) {
        const request = response.req
        if (!request || !response.setHeader) return

        const metadata = getRPCMetadata(context.active())
        const stream = request.url.split('?')[0].endsWith('/event-demo/event-stream')
        if (stream) connections.add(1)
        response.once('close', () => {
            if (stream) connections.add(-1)
            if (metadata) metadata.route = request.route?.path ?? 'other'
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
    traceExporter: new ApiTraceExporter(),
    instrumentations: [
        http,
        new UndiciInstrumentation({ requireParentforSpans: true }),
        new MongoDBInstrumentation()
    ]
})
sdk.start()
createRequire(import.meta.url)('node:http')

const logger = logs.getLogger('nest')
channel('nest.ecs.log').subscribe((record) => {
    const span = trace.getActiveSpan()?.spanContext()
    if (span) {
        record['trace.id'] = span.traceId
        record['span.id'] = span.spanId
    }
    if (version) record['service.version'] = version
    logger.emit({ severityText: record['log.level'], body: JSON.stringify(record) })
})

const meter = metrics.getMeter('nest')
const connections = meter.createUpDownCounter('nest.sse.connections')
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
