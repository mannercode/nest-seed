import assert from 'node:assert/strict'
import { channel } from 'node:diagnostics_channel'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { buffer } from 'node:stream/consumers'
import { test } from 'node:test'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'

async function listen(server) {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    return 'http://127.0.0.1:' + server.address().port
}

async function serve() {
    const server = createServer(async (req, res) => {
        if (req.url.startsWith('/api/')) {
            const upstream = await fetch(workerData.apiOrigin + req.url.slice('/api'.length))
            res.writeHead(upstream.status).end(await upstream.text())
        } else if (req.url.startsWith('/storage?')) {
            res.writeHead(503).end()
        } else if (req.url === '/internal') {
            res.end(req.headers.traceparent)
        } else {
            const record = { message: 'request-started', 'log.level': 'info' }
            channel('nest.ecs.log').publish(record)
            const internal = await fetch(origin + '/internal')
            res.end(
                JSON.stringify({
                    record,
                    incoming: req.headers.traceparent,
                    outgoing: await internal.text()
                })
            )
        }
    })
    const origin = await listen(server)
    parentPort.postMessage(origin)
    parentPort.once('message', () => server.close())
}

// 두 앱의 OpenTelemetry 전역 상태를 분리하고 각 서버보다 먼저 계측을 시작한다.
async function startServer(t, service, apiOrigin) {
    const received = {}
    const collector = createServer(async (req, res) => {
        const body = await buffer(req)
        received[req.url] = Buffer.concat([received[req.url] ?? Buffer.alloc(0), body])
        res.writeHead(200, { 'content-type': 'application/x-protobuf' }).end()
    })
    t.after(() => collector.close())
    const entry = new URL(`./${service}/telemetry.mjs`, import.meta.url)
    const worker = new Worker(import.meta.filename, {
        execArgv: ['--import=' + entry.href],
        env: {
            ...process.env,
            OTEL_SERVICE_NAME: service,
            OTEL_EXPORTER_OTLP_ENDPOINT: await listen(collector),
            RELEASE_VERSION: 'build-test'
        },
        workerData: { apiOrigin }
    })
    t.after(() => worker.terminate())
    const [origin] = await once(worker, 'message')
    return {
        origin,
        async close() {
            const exit = once(worker, 'exit')
            worker.postMessage('close')
            const [code] = await exit
            assert.equal(code, 0)
            return received
        }
    }
}

async function traceRequests(t) {
    const api = await startServer(t, 'api')
    const web = await startServer(t, 'web', api.origin)
    const result = await fetch(web.origin + '/api/event-demo/event-stream?filter=private-query')
    assert.equal(result.status, 200)
    assert.equal(result.headers.get('x-nest-release'), 'build-test')
    const { record, incoming, outgoing } = await result.json()
    const webData = await web.close()
    const apiData = await api.close()

    assert.match(record['trace.id'], /^[a-f0-9]{32}$/)
    assert.equal(record['service.version'], 'build-test')
    const [, webTraceId, webClientId] = incoming.split('-')
    const [, apiTraceId, apiClientId] = outgoing.split('-')
    assert.equal(webTraceId, record['trace.id'])
    assert.equal(apiTraceId, record['trace.id'])
    const spans = [
        [webClientId, webData],
        [record['span.id'], apiData],
        [apiClientId, apiData]
    ]
    assert.equal(new Set(spans.map(([id]) => id)).size, 3)

    for (const data of [apiData, webData]) {
        assert.ok(data['/v1/traces'].includes(Buffer.from(record['trace.id'], 'hex')))
        assert.equal(data['/v1/traces'].includes('private-query'), false)
        assert.ok(data['/v1/metrics'].includes('http.server.request.duration'))
        assert.ok(data['/v1/metrics'].includes('nest.process.cpu'))
        assert.ok(data['/v1/metrics'].includes('nest.process.memory'))
    }
    // OTLP Span에서 span_id(필드 2)와 parent_span_id(필드 4)는 각각 8바이트다.
    for (const [id, source] of spans) {
        assert.match(id, /^[a-f0-9]{16}$/)
        assert.ok(source['/v1/traces'].includes(Buffer.from(`1208${id}`, 'hex')), `span_id ${id}`)
        assert.ok(
            apiData['/v1/traces'].includes(Buffer.from(`2208${id}`, 'hex')),
            `parent_span_id ${id}`
        )
    }
    assert.ok(apiData['/v1/metrics'].includes('nest.sse.connections'))
    assert.ok(apiData['/v1/logs'].includes(JSON.stringify(record)))
    assert.ok(webData['/v1/logs'].includes('web request'))
    assert.ok(webData['/v1/logs'].includes('/api/*'))
}

async function trackUploadFailure(t) {
    const web = await startServer(t, 'web')
    const result = await fetch(web.origin + '/storage?url=private-signature', { method: 'POST' })
    assert.equal(result.status, 503)
    const data = await web.close()
    assert.ok(data['/v1/metrics'].includes('nest.upload.failures'))
    assert.ok(data['/v1/logs'].includes('/storage'))
    for (const body of Object.values(data)) assert.equal(body.includes('private-signature'), false)
}

if (isMainThread) {
    test(
        '웹과 API가 내부 요청까지 하나의 트레이스로 연결하고 스팬에서 URL 쿼리를 제외한다',
        traceRequests
    )
    test('웹이 사진 업로드 실패를 기록하고 OTLP 전송 시 URL 쿼리를 제외한다', trackUploadFailure)
} else await serve()
