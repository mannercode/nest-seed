import { createRequire } from 'node:module'
import { hostname } from 'node:os'
import { context, logs, metrics } from '@opentelemetry/api'
import { getRPCMetadata, W3CTraceContextPropagator } from '@opentelemetry/core'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto'
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http'
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { NodeSDK } from '@opentelemetry/sdk-node'

// URL, DB 쿼리, 예외에는 사용자 입력이나 인증 정보가 들어갈 수 있다.
const allowedAttributes = new Set([
    'http.request.method',
    'http.response.status_code',
    'http.route',
    'db.system.name',
    'db.operation.name',
    'db.collection.name',
    'error.type'
])

class ServiceTraceExporter extends OTLPTraceExporter {
    constructor(allowedSpanNames) {
        super()
        this.allowedSpanNames = new Set(allowedSpanNames)
    }

    export(spans, done) {
        super.export(
            spans.map((span) => {
                const attributes = Object.fromEntries(
                    Object.entries(span.attributes).filter(([key]) => allowedAttributes.has(key))
                )
                const operation =
                    attributes['db.operation.name'] ?? attributes['http.request.method']
                return {
                    ...span,
                    spanContext: () => span.spanContext(),
                    name:
                        operation ??
                        (this.allowedSpanNames.has(span.name)
                            ? span.name
                            : span.instrumentationScope.name),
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

function registerProcessMetrics(meter, scope) {
    let lastTime = performance.now()
    let lastCpu = process.cpuUsage()
    meter.createObservableGauge(`${scope}.process.cpu`).addCallback((result) => {
        const now = performance.now()
        const cpu = process.cpuUsage()
        result.observe(
            (cpu.user + cpu.system - lastCpu.user - lastCpu.system) / ((now - lastTime) * 1000)
        )
        lastCpu = cpu
        lastTime = now
    })
    meter
        .createObservableGauge(`${scope}.process.memory`)
        .addCallback((result) => result.observe(process.memoryUsage.rss()))
}

/**
 * 서버 모듈을 불러오기 전에 프로세스마다 한 번 호출한다.
 * onRequest에서 setRoute에 전달하는 경로와 allowedSpanNames에는 사용자 입력을 넣지 않는다.
 */
export function startTelemetry({
    scope,
    version,
    allowedSpanNames,
    instrumentations = [],
    ignoreIncomingRequestHook,
    onRequest
}) {
    const { OTEL_SERVICE_NAME: service, OTEL_EXPORTER_OTLP_ENDPOINT: endpoint } = process.env
    if (!service || !endpoint)
        throw new Error(
            'Set OTEL_SERVICE_NAME and OTEL_EXPORTER_OTLP_ENDPOINT before enabling telemetry'
        )

    const http = new HttpInstrumentation({
        ignoreIncomingRequestHook,
        responseHook(_span, response) {
            if (!response.req || !response.setHeader) return
            const metadata = getRPCMetadata(context.active())
            onRequest?.({
                request: response.req,
                response,
                path: response.req.url.split('?')[0],
                setRoute(route) {
                    if (metadata) metadata.route = route
                }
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
        traceExporter: new ServiceTraceExporter(allowedSpanNames),
        instrumentations: [
            http,
            new UndiciInstrumentation({ requireParentforSpans: true }),
            ...instrumentations
        ]
    })
    sdk.start()
    // ESM 진입점도 require 훅이 HTTP 서버를 계측한 뒤 시작한다.
    createRequire(import.meta.url)('node:http')

    const meter = metrics.getMeter(scope)
    registerProcessMetrics(meter, scope)
    async function shutdown() {
        process.removeListener('beforeExit', shutdown)
        await sdk.shutdown()
    }
    process.once('beforeExit', shutdown)
    return { logger: logs.getLogger(scope), meter, shutdown }
}
