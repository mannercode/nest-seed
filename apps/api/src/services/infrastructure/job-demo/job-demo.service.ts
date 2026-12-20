import { propagation, context } from '@opentelemetry/api'
import { Injectable } from '@nestjs/common'
import { CreateTextJobSchema, type CreateTextJobDto, type TextJobDto } from './dtos.js'
import { JobDemoRepository } from './job-demo.repository.js'
import { TextJobWorkflowClient } from './text-job.workflow.js'
@Injectable()
export class JobDemoService {
    constructor(
        private readonly repository: JobDemoRepository,
        private readonly workflow: TextJobWorkflowClient
    ) {}
    pendingCount() {
        return this.repository.pendingCount()
    }
    async submit(userId: string, input: CreateTextJobDto) {
        const { text } = CreateTextJobSchema.parse(input)
        const job = await this.repository.create(userId)
        // 영속 입력에 baggage나 인증 헤더를 저장하지 않는다.
        const carrier: Record<string, string> = {}
        propagation.inject(context.active(), carrier)
        await this.workflow.submit(
            { jobId: job.id, text, traceparent: carrier.traceparent },
            job.id
        )
        return { jobId: job.id }
    }
    async getStatus(userId: string, jobId: string): Promise<TextJobDto> {
        const job = await this.repository.getForUser(jobId, userId)
        return job.result === null
            ? { jobId, status: 'pending' }
            : { jobId, status: 'completed', result: job.result }
    }
}
