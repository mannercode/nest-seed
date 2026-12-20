import { defineWorkflow, RestateWorkflowClient } from '@mannercode/nest-common'
import { ROOT_CONTEXT, propagation, trace, SpanKind } from '@opentelemetry/api'
import { Injectable } from '@nestjs/common'
import { AppConfigService } from '#config'
import {
    type TextJobInput,
    TextJobInputSchema,
    TextJobResultSchema,
    type TextJobResult
} from './dtos.js'
import { JobDemoRepository } from './job-demo.repository.js'

@Injectable()
export class TextJobWorkflow {
    readonly definition
    constructor(repository: JobDemoRepository, config: AppConfigService) {
        this.definition = defineWorkflow({
            name: 'TextJob-' + config.projectId,
            input: TextJobInputSchema,
            run: async (ctx, input) => {
                const parent = propagation.extract(ROOT_CONTEXT, input)
                return trace
                    .getTracer('nest.jobs')
                    .startActiveSpan(
                        'TextJob.run',
                        { kind: SpanKind.CONSUMER },
                        parent,
                        async (span) => {
                            try {
                                const result = await ctx.run(
                                    'uppercase text',
                                    async () => {
                                        const text = input.text.toUpperCase()
                                        return { text, characterCount: [...text].length }
                                    },
                                    {}
                                )
                                await ctx.run(
                                    'store result',
                                    async () => repository.complete(input.jobId, result),
                                    { initialRetryInterval: 1000 }
                                )
                                return result
                            } finally {
                                span.end()
                            }
                        }
                    )
            },
            options: {
                abortTimeout: 5000,
                inactivityTimeout: 65000,
                workflowRetention: 24 * 60 * 60 * 1000
            }
        })
    }
}
@Injectable()
export class TextJobWorkflowClient extends RestateWorkflowClient<TextJobInput, TextJobResult> {
    constructor(workflow: TextJobWorkflow, config: AppConfigService) {
        super(workflow.definition, config.restate.ingressUrl, TextJobResultSchema)
    }
}
