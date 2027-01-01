import { ArgumentsHost, Catch, HttpException, Logger } from '@nestjs/common'
import { BaseExceptionFilter } from '@nestjs/core'
import { Request } from 'express'
import { defaultTo } from '@mannercode/utils'
import { elapsedSinceRequestStart } from './request-timing.js'
import type { HttpErrorLog } from './types.js'

// Nest는 일치하는 예외 필터 하나만 실행하므로 동작을 확장할 때는 상속 후 super.catch()를 호출한다.
@Catch(Error)
export class HttpExceptionLoggerFilter extends BaseExceptionFilter {
    catch(exception: Error, host: ArgumentsHost) {
        const contextType = host.getType()

        if (contextType === 'http') {
            this.logHttp(exception, host)
        } else {
            Logger.error('HttpExceptionLoggerFilter: unknown context type', {
                contextType,
                message: exception.message
            })
        }

        super.catch(exception, host)
    }

    protected logHttp(exception: Error, host: ArgumentsHost) {
        const httpContext = host.switchToHttp()
        const request = httpContext.getRequest<Request>()
        const { method } = request
        const routePath =
            typeof request.route?.path === 'string' ? request.route.path : request.path
        const log: HttpErrorLog = {
            contextType: 'http',
            duration: `${elapsedSinceRequestStart(request)}ms`,
            error: { name: exception.name },
            request: { method, route: request.baseUrl + routePath },
            stack: [],
            statusCode: 500
        }

        if (exception instanceof HttpException) {
            log.statusCode = exception.getStatus()
            const response = exception.getResponse()
            if (
                typeof response === 'object' &&
                'code' in response &&
                typeof response.code === 'string'
            ) {
                log.error.code = response.code
            }

            // Nest의 404 예외 메시지에 요청 쿼리 전체가 들어갈 수 있다.
            if (log.statusCode < 500) {
                Logger.warn('fail', log)
                return
            }
            log.error.cause = exception.cause
        }

        log.stack = defaultTo(exception.stack, '').split('\n')
        Logger.error('error', log)
    }
}
