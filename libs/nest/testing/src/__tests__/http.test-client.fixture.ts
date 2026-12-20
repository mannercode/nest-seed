import type { Request, Response } from 'express'
import {
    All,
    BadRequestException,
    Body,
    Controller,
    Get,
    Header,
    Headers,
    HttpCode,
    Post,
    Req,
    Res,
    Sse
} from '@nestjs/common'
import { Observable, Subject } from 'rxjs'
import { createHttpTestContext, HttpTestClient } from '#testing'

type RawEvents = { content: string; contentType: string; continuation?: string }

export type HttpTestClientFixture = {
    httpClient: HttpTestClient
    setRawEvents: (events: RawEvents) => void
    teardown: () => Promise<void>
}

@Controller()
class HttpTestClientController {
    private readonly pendingEvents = new Subject<{ data: { status: string } }>()
    private splitEventResponse: Response
    private rawEventResponse: Response
    private rawEventData: RawEvents

    setRawEvents(events: RawEvents) {
        this.rawEventData = events
    }

    @Post('raw-events')
    @HttpCode(200)
    rawEvents(@Res() res: Response) {
        const { content, contentType, continuation } = this.rawEventData
        res.set('Content-Type', contentType)
        if (continuation !== undefined) {
            this.rawEventResponse = res
            res.write(`data: fixture-ready\n\n${content}`)
        } else {
            res.end(`${content}data: fixture-complete\n\n`)
        }
    }

    @Post('complete-raw-events')
    completeRawEvents() {
        this.rawEventResponse.end(`${this.rawEventData.continuation}data: fixture-complete\n\n`)
    }

    @Get('split-utf8-event')
    splitUtf8Event(@Res() res: Response) {
        this.splitEventResponse = res
        res.type('text/event-stream')
        // 한글 한 글자가 두 번에 나뉘어 도착하도록 클라이언트가 `ready`를 받은 뒤에야 나머지 바이트를 보낸다.
        res.write(
            Buffer.concat([
                Buffer.from('data: ready\n\ndata: '),
                Buffer.from('한글').subarray(0, 1)
            ])
        )
    }

    @Post('complete-utf8-event')
    completeUtf8Event() {
        this.splitEventResponse.end(
            Buffer.concat([Buffer.from('한글').subarray(1), Buffer.from('\n\n')])
        )
    }

    @Sse('events-after-ready')
    eventsAfterReady() {
        return this.pendingEvents.asObservable()
    }

    @Post('emit-event')
    emitEvent() {
        this.pendingEvents.next({ data: { status: 'succeeded' } })
    }

    // 64비트 정수의 정밀도를 잃지 않도록 JSON을 직접 쓴다.
    @Get('big-int')
    @Header('Content-Type', 'application/json')
    getBigInt(@Res() res: Response) {
        res.send('{"v":9223372036854775807,"note":"id: 9223372036854775807"}')
    }

    @Get('timestamp')
    getTimestamp() {
        return { at: new Date('2023-06-18T12:12:34.567Z') }
    }

    @Get('date-strings')
    getDateStrings() {
        return {
            date: Temporal.PlainDate.from('2023-06-18'),
            expanded: { at: '+010000-01-02T03:04:05Z', date: '-000001-12-31' },
            invalid: { at: '2025-13-01T00:00:00Z', date: '2025-02-30' }
        }
    }

    @Get('always-200')
    getAlways200() {
        return { ok: true }
    }

    @Get('redirect')
    redirect(@Res() res: Response) {
        res.status(302).location('/always-200').end()
    }

    @Post('body-merging')
    verifyBodyMerging(@Body() body: Record<string, unknown>) {
        if (body.first !== true || body.second !== false) {
            throw new BadRequestException('both body fragments are required')
        }
    }

    @All('request')
    inspectRequest(@Req() request: Request) {
        return {
            method: request.method,
            client: request.get('x-client'),
            trace: request.get('x-trace'),
            search: request.query.search
        }
    }

    // multipart 등 임의 요청 검증용이다. 본문 파싱 없이 원본 스트림을 모아 반환한다.
    @Post('inspect')
    async inspect(@Headers('content-type') contentType: string, @Req() req: Request) {
        const chunks: Buffer[] = []
        return new Promise<{ body: string; contentType: string }>((resolve, reject) => {
            req.on('data', (chunk: Buffer) => chunks.push(chunk))
            req.on('end', () =>
                resolve({ body: Buffer.concat(chunks).toString('utf8'), contentType })
            )
            req.on('error', reject)
        })
    }

    @Sse('events')
    events(): Observable<{ data: { sagaId: string; status: string } }> {
        return new Observable((subscriber) => {
            subscriber.next({ data: { sagaId: 'abc', status: 'waiting' } })
            subscriber.next({ data: { sagaId: 'abc', status: 'processing' } })
            subscriber.next({ data: { sagaId: 'abc', status: 'succeeded' } })
            subscriber.complete()
        })
    }

    @Sse('event-error')
    eventError(): Observable<{ data: any; type: 'error' }> {
        return new Observable((subscriber) => {
            subscriber.next({ data: 'oops', type: 'error' })
            subscriber.complete()
        })
    }

    @Get('not-found-text')
    notFoundText(@Res() res: Response) {
        res.status(404).json({ error: 'Not Found', message: 'Cannot GET' })
    }

    @Get('disconnect-before-headers')
    disconnectBeforeHeaders(@Res() res: Response) {
        res.destroy()
    }

    @Get('unavailable-event-stream')
    unavailableEventStream(@Res() res: Response) {
        res.status(503).type('text/event-stream').end()
    }
}

export async function receiveRawEvents({ httpClient }: HttpTestClientFixture): Promise<string[]> {
    const completion = Promise.withResolvers<void>()
    const events: string[] = []
    let continuationRequest: Promise<unknown> | undefined

    httpClient.post('/raw-events').sse((data) => {
        if (data === 'fixture-ready') {
            // 응답을 나눠 받기 위해 클라이언트가 `fixture-ready`를 받은 뒤에 나머지 데이터를 요청한다.
            continuationRequest = new HttpTestClient(httpClient.serverUrl)
                .post('/complete-raw-events')
                .created()
            void continuationRequest.catch(completion.reject)
        } else if (data === 'fixture-complete') {
            completion.resolve()
        } else {
            events.push(data)
        }
    }, completion.reject)

    try {
        await completion.promise
        await continuationRequest
        return events
    } finally {
        httpClient.abort()
    }
}

export async function createHttpTestClientFixture(): Promise<HttpTestClientFixture> {
    const { httpClient, ...ctx } = await createHttpTestContext({
        controllers: [HttpTestClientController]
    })

    const teardown = async () => {
        await ctx.close()
    }

    const controller = ctx.module.get(HttpTestClientController)
    return { httpClient, setRawEvents: (events) => controller.setRawEvents(events), teardown }
}
