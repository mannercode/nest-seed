import { ecsFormat } from '@elastic/ecs-winston-format'
import { channel } from 'node:diagnostics_channel'
import winston from 'winston'
import { z } from 'zod'

export const ConsoleLogLevelSchema = z.enum([...Object.keys(winston.config.npm.levels), 'silent'])

export type LoggerConfig = {
    consoleLogLevel: string
    environment: string
    serviceName: string
    serviceNodeName: string
}

const logChannel = channel('nest.ecs.log')
const message = Symbol.for('message')
const sensitive =
    /password|token|secret|authorization|cookie|access[_-]?key|signature|credential|^body$|^email$/i

// ECS 변환 후에 처리해야 직렬화된 예외의 중첩 속성까지 마스킹할 수 있다.
const redact = winston.format((info) => {
    const record = JSON.parse(String(info[message]), (key, value: unknown) => {
        if (sensitive.test(key)) return '[REDACTED]'
        if (typeof value !== 'string') return value
        return value
            .replace(/Bearer\s+[^\s,]+/gi, 'Bearer [REDACTED]')
            .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/]+@/gi, '$1[REDACTED]@')
            .replace(/(\/storage|https?:\/\/[^\s?]+)\?[^\s]+/gi, '$1?[REDACTED]')
    })
    logChannel.publish(record)
    info[message] = JSON.stringify(record)
    return info
})

export function createWinstonLogger(config: LoggerConfig) {
    const { consoleLogLevel, environment, serviceName, serviceNodeName } = config

    ConsoleLogLevelSchema.parse(consoleLogLevel)
    const transports: winston.transport[] = []

    if (consoleLogLevel !== 'silent') {
        transports.push(
            new winston.transports.Console({
                format: winston.format.combine(
                    ecsFormat({
                        apmIntegration: false,
                        serviceEnvironment: environment,
                        serviceName,
                        serviceNodeName
                    }),
                    redact()
                ),
                handleExceptions: true,
                handleRejections: true,
                level: consoleLogLevel
            })
        )
    }

    return winston.createLogger({ silent: consoleLogLevel === 'silent', transports })
}
