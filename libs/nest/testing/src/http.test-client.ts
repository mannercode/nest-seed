import { HttpStatus } from '@nestjs/common'
import superagent, { type Response } from 'superagent'
import { SseDecoder } from './sse-decoder.js'

export type { Response }

type ResponseSchema<T> = { parse: (value: unknown) => T }
export type TypedResponse<T> = Omit<Response, 'body'> & { body: T }

type ResponseOptions<T> = { schema?: ResponseSchema<T>; expected?: unknown }

/** 리디렉션을 따라가지 않고 첫 응답을 사용한다. */
export class HttpTestClient {
    private currentRequest: superagent.Request

    constructor(readonly serverUrl: string) {}

    abort() {
        this.currentRequest.abort()
    }

    accepted = this.status(HttpStatus.ACCEPTED)

    attachments(
        items: Array<{
            file: Buffer | string
            name: string
            options?: string | { contentType?: string; filename?: string }
        }>
    ): this {
        items.forEach(({ file, name, options }) => {
            this.currentRequest.attach(name, file, options)
        })
        return this
    }

    badRequest = this.status(HttpStatus.BAD_REQUEST)

    body(body: Record<string, any>): this {
        this.currentRequest.send(body)
        return this
    }

    conflict = this.status(HttpStatus.CONFLICT)

    created = this.status(HttpStatus.CREATED)

    delete(url: string): this {
        this.currentRequest = superagent.delete(`${this.serverUrl}${url}`)
        return this
    }

    fields(fields: Array<{ name: string; value: string }>): this {
        fields.forEach(({ name, value }) => {
            this.currentRequest.field(name, value)
        })
        return this
    }

    forbidden = this.status(HttpStatus.FORBIDDEN)

    get(url: string): this {
        this.currentRequest = superagent.get(`${this.serverUrl}${url}`)
        return this
    }

    headers(headers: Record<string, string>): this {
        Object.entries(headers).forEach(([key, value]) => {
            this.currentRequest.set(key, value)
        })
        return this
    }

    internalServerError = this.status(HttpStatus.INTERNAL_SERVER_ERROR)

    noContent = this.status(HttpStatus.NO_CONTENT)

    notFound = this.status(HttpStatus.NOT_FOUND)

    /** 상태 코드 200을 검증한다. 본문 검증 옵션은 {@link HttpTestClient.send}와 같다. */
    ok = this.status(HttpStatus.OK)
    patch(url: string): this {
        this.currentRequest = superagent.patch(`${this.serverUrl}${url}`)
        return this
    }
    payloadTooLarge = this.status(HttpStatus.PAYLOAD_TOO_LARGE)
    post(url: string): this {
        this.currentRequest = superagent.post(`${this.serverUrl}${url}`)
        return this
    }
    put(url: string): this {
        this.currentRequest = superagent.put(`${this.serverUrl}${url}`)
        return this
    }
    query(query: Record<string, any>): this {
        this.currentRequest.query(query)
        return this
    }

    /** 상태 코드를 검사하지 않고 HTTP 오류 응답도 그대로 반환한다. */
    send(): Promise<Response>
    /**
     * 전역 `expect`로 상태 코드를 검증한다. `schema`가 있으면 `response.body`를 파싱 결과로 바꾼다.
     * 그 뒤 `expected`가 `undefined`가 아니면 `response.body`와 비교한다.
     */
    send<T = Response['body']>(
        status: number,
        options?: ResponseOptions<T>
    ): Promise<TypedResponse<T>>
    async send<T>(status?: number, { schema, expected }: ResponseOptions<T> = {}) {
        const response = await this.currentRequest.redirects(0).ok(() => true)
        if (status === undefined) return response

        if (response.status !== status) {
            console.log(JSON.stringify(response.body))
        }

        expect(response.status).toEqual(status)

        if (schema) {
            response.body = schema.parse(response.body)
        }

        if (expected !== undefined) {
            expect(response.body).toEqual(expected)
        }

        return response
    }
    serviceUnavailable = this.status(HttpStatus.SERVICE_UNAVAILABLE)
    /** 메시지 본문과 해당 프레임의 id 필드를 전달한다. id가 없으면 두 번째 인자는 undefined다. */
    sse(
        messageHandler: (data: string, id: string | undefined) => void,
        errorHandler: (reason: any) => void,
        readyHandler?: () => void
    ): this {
        const decoder = new SseDecoder((message) => {
            if (message.event === 'error') {
                errorHandler(message)
            } else if (message.data !== undefined) {
                messageHandler(message.data, message.id)
            }
        })

        this.currentRequest
            .redirects(0)
            .set('Accept', 'text/event-stream')
            .buffer(true)
            .ok(() => true)
            .parse((response, done) => {
                let errorBody = ''
                const isEventStream =
                    response.statusCode === 200 &&
                    response.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase() ===
                        'text/event-stream'

                response.setEncoding('utf8')
                response.on('data', (chunk: string) => {
                    if (isEventStream) decoder.write(chunk)
                    else errorBody += chunk
                })
                response.on('end', () => {
                    if (isEventStream) {
                        decoder.end()
                    } else {
                        errorHandler(
                            errorBody.trim() ||
                                new Error(`Unexpected SSE response (HTTP ${response.statusCode})`)
                        )
                    }
                    done(null, null)
                })
                if (isEventStream) readyHandler?.()
            })
            .end((requestError) => {
                if (requestError) errorHandler(requestError)
            })

        return this
    }
    tooManyRequests = this.status(HttpStatus.TOO_MANY_REQUESTS)
    unauthorized = this.status(HttpStatus.UNAUTHORIZED)
    unprocessableEntity = this.status(HttpStatus.UNPROCESSABLE_ENTITY)
    unsupportedMediaType = this.status(HttpStatus.UNSUPPORTED_MEDIA_TYPE)
    private status(status: number) {
        return <T = Response['body']>(options?: ResponseOptions<T>) => this.send(status, options)
    }
}
