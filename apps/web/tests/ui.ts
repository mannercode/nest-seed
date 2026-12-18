import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const configPath = join(process.env.WORKSPACE_ROOT!, '.devcontainer/devcontainer.json')
const config: { forwardPorts: number[]; portsAttributes: Record<number, { label: string }> } =
    JSON.parse(readFileSync(configPath, 'utf8'))

function forwardedPort(label: string): number {
    const port = config.forwardPorts.find((port) => config.portsAttributes[port]?.label === label)
    if (!port) throw new Error(`${configPath}에 ${label} 포트가 없습니다.`)
    return port
}

const host = '127.0.0.1'
const uiPort = forwardedPort('Playwright UI')
const runnerPort = forwardedPort('Playwright Runner')
const uiUrl = `http://${host}:${uiPort}`
const runnerUrl = `http://${host}:${runnerPort}`

// Playwright 1.66은 테스트 제어와 실행 화면을 다른 출처에서 제공한다.
// 첫 요청은 실행기로 보내고 이후 화면 요청은 리다이렉트가 알려 준 포트로 전달한다.
let tracePort: number | undefined
const server = createServer((req, res) => {
    const start = req.url === '/'
    const port = start ? runnerPort : tracePort
    if (!port) return res.writeHead(404).end()

    const upstream = request(
        { host, port, path: req.url, method: req.method, headers: req.headers },
        (response) => {
            const { headers, statusCode } = response
            if (start && headers.location) {
                const url = new URL(headers.location, runnerUrl)
                const trace = url.searchParams.get('traceViewer')?.match(/^(\d+)(\/.*)$/)
                if (!trace) {
                    response.resume()
                    res.writeHead(502).end('Playwright traceViewer address missing')
                    return
                }
                tracePort = Number(trace[1])
                url.searchParams.set('traceViewer', `${uiPort}${trace[2]}`)
                headers.location = url.href
            }
            res.writeHead(statusCode!, headers)
            response.pipe(res)
        }
    )
    upstream.on('error', (error) => res.destroy(error))
    res.on('close', () => upstream.destroy())
    req.pipe(upstream)
})

const cliPath = fileURLToPath(import.meta.resolve('@playwright/test/cli'))
const runner = spawn(
    process.execPath,
    [cliPath, 'test', ...process.argv.slice(2), '--ui-host', host, '--ui-port', String(runnerPort)],
    { stdio: ['inherit', 'pipe', 'inherit'] }
)
process.on('SIGINT', () => runner.kill('SIGINT'))
process.on('SIGTERM', () => runner.kill('SIGTERM'))
runner.on('exit', (code, signal) => process.exit(signal === 'SIGINT' ? 130 : (code ?? 1)))
server.on('error', (error) => {
    console.error(`Playwright UI를 ${uiUrl}에서 열 수 없습니다. ${error.message}`)
    runner.kill()
})

for await (const line of createInterface({ input: runner.stdout })) {
    if (server.listening || !line.startsWith('Listening on ')) {
        console.log(line)
        continue
    }
    // 지정한 포트가 사용 중이면 Playwright는 임의의 포트를 연다.
    if (line !== `Listening on ${runnerUrl}`) {
        console.error(`Playwright 실행기 포트 ${runnerPort}를 사용할 수 없습니다. ${line}`)
        runner.kill()
        break
    }
    server.listen(uiPort, host, () => console.log(`Playwright UI: ${uiUrl}`))
}
