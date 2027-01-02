// 각 앱의 telemetry.mjs가 아래의 startTelemetry()를 호출하면 계측이 시작된다.
// 하나의 요청이 여러 서비스를 거치는 전체 흐름을 트레이스라고 한다.
// 그 안에서 HTTP 호출이나 DB 조회 같은 작업 하나의 시작과 끝을 기록한 것이 스팬이다.

// ESM(.mjs)에는 require가 없으므로 createRequire로 이 파일에서 쓸 require를 만든다.
import { createRequire } from 'node:module'
import { hostname } from 'node:os'

// context로 현재 요청의 추적 정보에 접근하고, logs와 metrics로 앱의 로그와 측정값을 기록한다.
import { context, logs, metrics } from '@opentelemetry/api'
import { getRPCMetadata, W3CTraceContextPropagator } from '@opentelemetry/core'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto'
// Node.js의 http 모듈과 내장 fetch가 사용하는 Undici는 각각 계측해야 한다.
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http'
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { NodeSDK } from '@opentelemetry/sdk-node'

// URL, DB 쿼리, 예외에는 사용자 입력이나 인증 정보가 들어갈 수 있다.
// 스팬 속성은 아래 키만 허용한다. 각 속성의 값은 그대로 전송한다.
const allowedAttributes = new Set([
    'http.request.method',
    'http.response.status_code',
    'http.route',
    'db.system.name',
    'db.operation.name',
    'db.collection.name',
    'error.type'
])

// SDK가 끝난 스팬을 모아 보내기 직전에 전송할 내용을 선별한다.
// 로그와 메트릭은 별도로 전송되므로 이 필터를 거치지 않는다.
class ServiceTraceExporter extends OTLPTraceExporter {
    constructor(allowedSpanNames) {
        super()
        // 앱이 전송을 허용한 스팬 이름을 모아 둔다. 생략하면 빈 집합이 된다.
        this.allowedSpanNames = new Set(allowedSpanNames)
    }

    export(spans, done) {
        // map으로 원본 스팬마다 전송용 복사본을 만든다.
        // 부모 클래스가 복사본을 OTLP 형식으로 수집기에 보내고 done으로 결과를 알린다.
        super.export(
            spans.map((span) => {
                // 속성을 [키, 값] 쌍으로 펼쳐 허용한 항목만 다시 객체로 묶는다.
                const attributes = Object.fromEntries(
                    Object.entries(span.attributes).filter(([key]) => allowedAttributes.has(key))
                )
                // 스팬 이름에 실제 경로가 섞이지 않도록 DB 작업명이나 HTTP 메서드를 우선한다.
                const operation =
                    attributes['db.operation.name'] ?? attributes['http.request.method']
                return {
                    // ...span은 스팬의 종류와 시작·종료 시각 등을 복사한다.
                    // 프로토타입의 메서드와 getter는 복사되지 않는다.
                    // 그래서 SDK가 한도 초과로 버린 속성·이벤트·링크 수(dropped*Count)도 빠진다.
                    ...span,
                    // 원본의 메서드를 호출해 트레이스 ID와 스팬 ID를 유지한다.
                    spanContext: () => span.spanContext(),
                    // operation이 없으면 앱이 허용한 이름을 쓰고 나머지는 계측 모듈 이름을 쓴다.
                    name:
                        operation ??
                        (this.allowedSpanNames.has(span.name)
                            ? span.name
                            : span.instrumentationScope.name),
                    // 어떤 서비스에서 어떤 모듈이 이 작업을 기록했는지 식별한다.
                    resource: span.resource,
                    instrumentationScope: span.instrumentationScope,
                    // 이 작업을 시작한 부모 스팬과 연결하고 작업에 걸린 시간을 유지한다.
                    parentSpanContext: span.parentSpanContext,
                    duration: span.duration,
                    // 오류 메시지에는 입력값이 섞일 수 있어 스팬의 상태 코드만 남긴다.
                    status: { code: span.status.code },
                    attributes,
                    // 이벤트에는 예외 정보가, 다른 스팬과의 링크에는 별도 속성이 담길 수 있다.
                    events: [],
                    links: []
                }
            }),
            done
        )
    }
}

// 게이지(Gauge)는 수집 시점의 값을 나타낸다. SDK가 수집할 때마다 등록한 콜백을 실행한다.
function registerProcessMetrics(meter, scope) {
    // cpuUsage()는 누적 CPU 시간을 반환하므로 구간별 사용량을 계산할 기준값을 저장한다.
    let lastTime = performance.now()
    let lastCpu = process.cpuUsage()
    meter.createObservableGauge(`${scope}.process.cpu`).addCallback((result) => {
        const now = performance.now()
        const cpu = process.cpuUsage()
        // 이번 구간의 CPU 시간(user + system)을 실제 경과 시간으로 나눈다.
        // CPU 시간은 마이크로초이므로 performance.now()로 잰 밀리초에 1000을 곱해 단위를 맞춘다.
        // 코어 하나를 내내 쓰면 1이고 여러 코어를 동시에 쓰면 1을 넘을 수 있다.
        result.observe(
            (cpu.user + cpu.system - lastCpu.user - lastCpu.system) / ((now - lastTime) * 1000)
        )
        // 이번 측정값이 다음 구간의 시작점이 된다.
        lastCpu = cpu
        lastTime = now
    })
    // RSS는 자바스크립트 힙을 포함해 프로세스가 현재 사용하는 물리 메모리 크기(바이트)다.
    meter
        .createObservableGauge(`${scope}.process.memory`)
        .addCallback((result) => result.observe(process.memoryUsage.rss()))
}

/**
 * 서버 모듈을 불러오기 전에 프로세스마다 한 번 호출한다.
 * scope는 로거와 미터의 이름이자 프로세스 메트릭 이름의 접두사다.
 * version은 계측 대상 앱의 배포 버전이다.
 * onRequest에서 setRoute에 전달하는 경로와 allowedSpanNames에는 사용자 입력을 넣지 않는다.
 * 종료 신호를 받은 뒤에도 남은 데이터를 보내려면 프로세스 종료 전에 await shutdown()을 호출한다.
 */
export function startTelemetry({
    scope,
    version,
    allowedSpanNames,
    instrumentations = [],
    ignoreIncomingRequestHook,
    onRequest
}) {
    // 수집기 주소는 여기서 설정 여부만 확인한다. SDK와 전송기가 환경 변수에서 직접 읽는다.
    const { OTEL_SERVICE_NAME: service, OTEL_EXPORTER_OTLP_ENDPOINT: endpoint } = process.env
    if (!service || !endpoint)
        throw new Error(
            'Set OTEL_SERVICE_NAME and OTEL_EXPORTER_OTLP_ENDPOINT before enabling telemetry'
        )

    const http = new HttpInstrumentation({
        // 앱이 true를 반환한 요청은 계측을 건너뛴다. 이때 아래 responseHook도 실행되지 않는다.
        ignoreIncomingRequestHook,
        responseHook(_span, response) {
            // 이 훅은 외부 호출의 응답에도 실행된다. 서버가 클라이언트에 보낼 응답만 앱에 넘긴다.
            if (!response.req || !response.setHeader) return
            // 응답이 닫힐 때도 setRoute가 이 요청의 메타데이터를 쓸 수 있도록 미리 가져온다.
            const metadata = getRPCMetadata(context.active())
            // 앱의 콜백은 라우팅 전에 실행된다. 최종 상태 코드는 응답의 close 이벤트에서 읽는다.
            onRequest?.({
                request: response.req,
                response,
                // 쿼리를 뺀 경로에도 사용자 ID 등이 남을 수 있다. 앱은 이 값으로 경로를 분류한다.
                path: response.req.url.split('?')[0],
                setRoute(route) {
                    // /users/42 같은 요청을 /users/:id로 묶어 기록할 수 있다.
                    // 응답 종료 시 HTTP 계측기가 이 값을 스팬과 메트릭의 http.route에 넣는다.
                    if (metadata) metadata.route = route
                }
            })
        }
    })

    // SDK는 스팬, 로그, 메트릭에 공통으로 붙일 서비스 정보를 관리한다.
    const sdk = new NodeSDK({
        // 실행 환경을 자동으로 탐색하지 않고 서비스 이름, 인스턴스, 버전을 직접 지정한다.
        autoDetectResources: false,
        resource: resourceFromAttributes({
            'service.name': service,
            // 같은 서비스를 여러 컨테이너에서 실행할 때 호스트명으로 구분한다.
            'service.instance.id': hostname(),
            'service.version': version
        }),
        // traceparent와 tracestate 헤더로 서비스 간 추적을 이어 간다. baggage는 전파하지 않는다.
        textMapPropagator: new W3CTraceContextPropagator(),
        // 스팬에는 위 필터를 적용하고 로그와 메트릭 전송은 SDK 설정을 따른다.
        traceExporter: new ServiceTraceExporter(allowedSpanNames),
        instrumentations: [
            http,
            // fetch는 현재 작업에 유효한 부모 스팬이 있을 때만 자식 스팬을 만든다.
            new UndiciInstrumentation({ requireParentforSpans: true }),
            // MongoDB 계측기처럼 앱이 선택한 계측기를 추가한다.
            ...instrumentations
        ]
    })
    // 계측기를 활성화하고 logs와 metrics 등에서 쓸 전역 공급자를 등록한다.
    sdk.start()
    // ESM의 정적 import는 sdk.start()보다 먼저 실행된다.
    // 여기서 require로 node:http를 불러와 앱이 서버를 만들기 전에 계측 훅을 적용한다.
    createRequire(import.meta.url)('node:http')

    // 앱이 자체 메트릭을 기록할 때도 이 미터를 함께 쓴다.
    const meter = metrics.getMeter(scope)
    registerProcessMetrics(meter, scope)

    async function shutdown() {
        // 앱이 직접 종료를 요청했다면 beforeExit에서 다시 호출하지 않도록 한다.
        process.removeListener('beforeExit', shutdown)
        // 버퍼에 남은 스팬과 로그, 마지막 메트릭을 전송하고 SDK 자원을 정리한다.
        await sdk.shutdown()
    }
    // 이벤트 루프가 비면 한 번 정리한다. SIGTERM이나 process.exit() 때는 실행을 보장할 수 없다.
    process.once('beforeExit', shutdown)
    return { logger: logs.getLogger(scope), meter, shutdown }
}
