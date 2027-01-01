// next dev의 CLI와 Turbopack 작업자도 NODE_OPTIONS를 받는다.
// 서버 프로세스만 CLI와 IPC로 연결되어 있다.
const isWebServer = process.env.__NEXT_DEV_SERVER === '1' && process.connected
if (
    process.env.MONITORING_REPLICAS === '1' &&
    (process.env.OTEL_SERVICE_NAME === 'api' || isWebServer)
) {
    await import('./telemetry.mjs')
}
