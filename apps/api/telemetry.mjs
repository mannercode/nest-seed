import { channel } from 'node:diagnostics_channel'
import { startTelemetry } from '@mannercode/telemetry'
import { trace } from '@opentelemetry/api'
import { MongoDBInstrumentation } from '@opentelemetry/instrumentation-mongodb'

const version = process.env.RELEASE_VERSION
const { logger, meter, shutdown } = startTelemetry({
    scope: 'nest',
    version,
    allowedSpanNames: ['TextJob.run'],
    instrumentations: [new MongoDBInstrumentation()],
    ignoreIncomingRequestHook: (req) => /^\/health(?:\/|$)/.test(req.url),
    onRequest({ request, response, path, setRoute }) {
        const stream = path.endsWith('/event-demo/event-stream')
        if (stream) connections.add(1)
        response.once('close', () => {
            if (stream) connections.add(-1)
            // Express가 라우트를 결정한 뒤 경로 템플릿만 기록한다.
            setRoute(request.route?.path ?? 'other')
        })
    }
})

const connections = meter.createUpDownCounter('nest.sse.connections')
channel('nest.ecs.log').subscribe((record) => {
    const span = trace.getActiveSpan()?.spanContext()
    if (span) {
        record['trace.id'] = span.traceId
        record['span.id'] = span.spanId
    }
    if (version) record['service.version'] = version
    logger.emit({ severityText: record['log.level'], body: JSON.stringify(record) })
})

export { shutdown }
