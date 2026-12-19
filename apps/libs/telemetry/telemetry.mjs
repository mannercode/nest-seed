import { createRequire } from 'node:module'
import { channel } from 'node:diagnostics_channel'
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

// URL에는 S3 서명이, DB 쿼리와 예외에는 사용자 입력이 들어갈 수 있다.
const allowed = new Set([
    'http.request.method',
    'http.response.status_code',
    'http.route',
    'db.system.name',
    'db.operation.name',
    'db.collection.name',
    'error.type'
])
class ServiceTraceExporter extends OTLPTraceExporter {
    export(spans, done) {
        super.export(
            spans.map((span) => {
                const attributes = Object.fromEntries(
                    Object.entries(span.attributes).filter(([key]) => allowed.has(key))
                )
                const operation =
                    attributes['db.operation.name'] ?? attributes['http.request.method']
                return {
                    ...span,
                    spanContext: () => span.spanContext(),
                    name:
                        operation ??
                        (span.name === 'TextJob.run' ? span.name : span.instrumentationScope.name),
                    resource: span.resource,
                    instrumentationScope: span.instrumentationScope,
                    parentSpanContext: span.parentSpanContext,
                    duration: span.duration,
                    status: { code: span.status.code },
                    attributes,
                    events: [],
                    links: []
                }
            }),
            done
        )
    }
}

const sdk = new NodeSDK({
    autoDetectResources: false,
    resource: resourceFromAttributes({
        'service.name': service,
        'service.instance.id': hostname(),
        'service.version': version
    }),
    textMapPropagator: new W3CTraceContextPropagator(),
    traceExporter: new ServiceTraceExporter(),
    instrumentations: [
        new HttpInstrumentation({
            ignoreIncomingRequestHook: (req) => /^\/health(?:\/|$)/.test(req.url),
            responseHook(_span, res) {
                if (!res.req || !res.setHeader) return
                if (service === 'web' && version) res.setHeader('X-Nest-Release', version)
                const req = res.req
                const metadata = getRPCMetadata(context.active())
                const path = req.url.split('?')[0]
                const stream = path.endsWith('/event-demo/event-stream')
                if (stream) connections.add(1)
                res.once('close', () => {
                    if (stream) connections.add(-1)
                    const route =
                        req.route?.path ??
                        (path.startsWith('/api/')
                            ? '/api/*'
                            : path === '/storage'
                              ? '/storage'
                              : 'other')
                    if (metadata) metadata.route = route
                    if (path === '/storage' && req.method === 'POST' && res.statusCode >= 400)
                        uploadFailures.add(1)
                    if (service === 'web')
                        logger.emit({
                            severityText: res.statusCode >= 500 ? 'error' : 'info',
                            body: 'web request',
                            attributes: {
                                'http.route': route,
                                'http.response.status_code': res.statusCode
                            }
                        })
                })
            }
        }),
        new UndiciInstrumentation({ requireParentforSpans: true }),
        new MongoDBInstrumentation()
    ]
})
sdk.start()
// ESM 진입점도 require 훅이 HTTP 서버를 계측한 뒤 시작한다.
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
const uploadFailures = meter.createCounter('nest.upload.failures')
let lastTime = performance.now()
let lastCpu = process.cpuUsage()
meter.createObservableGauge('nest.process.cpu').addCallback((result) => {
    const now = performance.now()
    const cpu = process.cpuUsage()
    result.observe(
        (cpu.user + cpu.system - lastCpu.user - lastCpu.system) / ((now - lastTime) * 1000)
    )
    lastCpu = cpu
    lastTime = now
})
meter
    .createObservableGauge('nest.process.memory')
    .addCallback((result) => result.observe(process.memoryUsage.rss()))

export async function shutdown() {
    process.removeListener('beforeExit', shutdown)
    await sdk.shutdown()
}
process.once('beforeExit', shutdown)
