import assert from 'node:assert/strict'
import { channel } from 'node:diagnostics_channel'
import { once } from 'node:events'
import { test } from 'node:test'
import { Readable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { createServer } from 'node:http'

async function listen(server) {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    return 'http://127.0.0.1:' + server.address().port
}

test('웹 요청과 내부 호출의 추적 정보를 OTLP에 연결하고 URL 쿼리는 제외한다', async (t) => {
    const received = {}
    const collector = createServer(async (req, res) => {
        const body = await buffer(Readable.from(req))
        received[req.url] = Buffer.concat([received[req.url] ?? Buffer.alloc(0), body])
        res.writeHead(200, { 'content-type': 'application/x-protobuf' }).end()
    })
    t.after(() => collector.close())
    process.env.OTEL_SERVICE_NAME = 'web'
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = await listen(collector)
    process.env.RELEASE_VERSION = 'build-test'
    const { shutdown } = await import('./telemetry.mjs')
    let traceparent
    let record
    const server = createServer(async (req, res) => {
        if (req.url === '/internal') {
            traceparent = req.headers.traceparent
        } else {
            record = { message: 'request-started', 'log.level': 'info' }
            channel('nest.ecs.log').publish(record)
            await fetch(origin + '/internal')
        }
        res.end('done')
    })
    t.after(() => server.close())
    const origin = await listen(server)
    const result = await fetch(origin + '/storage?url=private-signature')
    assert.equal(result.status, 200)
    assert.equal(result.headers.get('x-nest-release'), 'build-test')
    await shutdown()
    assert.match(record['trace.id'], /^[a-f0-9]{32}$/)
    assert.match(record['span.id'], /^[a-f0-9]{16}$/)
    const [, traceId, clientSpanId] = traceparent.split('-')
    assert.equal(traceId, record['trace.id'])
    assert.match(clientSpanId, /^[a-f0-9]{16}$/)
    assert.notEqual(clientSpanId, record['span.id'])

    const traces = received['/v1/traces']
    assert.ok(traces.includes(Buffer.from(traceId, 'hex')))
    // OTLP Span에서 span_id(필드 2)와 parent_span_id(필드 4)는 각각 8바이트다.
    for (const id of [record['span.id'], clientSpanId]) {
        assert.ok(traces.includes(Buffer.from(`1208${id}`, 'hex')), `span_id ${id}`)
        assert.ok(traces.includes(Buffer.from(`2208${id}`, 'hex')), `parent_span_id ${id}`)
    }
    assert.ok(received['/v1/metrics'].includes('http.server.request.duration'))
    assert.ok(received['/v1/logs'].includes('web request'))
    assert.ok(received['/v1/logs'].includes(JSON.stringify(record)))
    for (const body of Object.values(received))
        assert.equal(body.includes('private-signature'), false)
})
