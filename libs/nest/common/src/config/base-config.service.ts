import { InternalServerErrorException } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'

export abstract class BaseConfigService {
    constructor(private readonly configService: ConfigService) {}

    getBoolean(key: string): boolean {
        const value = this.configService.get<unknown>(key)

        if (value === undefined) {
            throw new InternalServerErrorException('Internal server error', {
                cause: `Key '${key}' is not defined`
            })
        }

        if (typeof value === 'boolean') return value

        if (typeof value === 'string') {
            const lowered = value.trim().toLowerCase()
            if (lowered === 'true') return true
            if (lowered === 'false') return false
        }

        throw new InternalServerErrorException('Internal server error', {
            cause: `Key '${key}' is not a boolean: '${value}'`
        })
    }

    getNumber(key: string): number {
        const value = this.configService.get<unknown>(key)

        if (value === undefined) {
            throw new InternalServerErrorException('Internal server error', {
                cause: `Key '${key}' is not defined`
            })
        }

        const parsed = typeof value === 'string' && value.trim() ? Number(value) : value
        if (typeof parsed === 'number' && Number.isFinite(parsed)) return parsed

        throw new InternalServerErrorException('Internal server error', {
            cause: `Key '${key}' is not a finite number: '${value}'`
        })
    }

    getString(key: string): string {
        const value = this.configService.get<unknown>(key)

        if (value === undefined || value === '') {
            throw new InternalServerErrorException('Internal server error', {
                cause: `Key '${key}' is not defined`
            })
        }

        if (typeof value !== 'string') {
            throw new InternalServerErrorException('Internal server error', {
                cause: `Key '${key}' is not a string`
            })
        }

        return value
    }
}
