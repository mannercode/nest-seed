import { once } from 'node:events'
import { createServer } from 'node:http'

// 실행기의 연결 오류, 상태 불일치, 준비 실패를 실제 앱의 로그인 제한과 분리한다.
await using server = createServer((request, response) => {
    switch (`${request.method} ${request.url}`) {
        case 'GET /disconnect/health':
            response.destroy()
            return
        case 'GET /health':
            response.writeHead(200).end('{}')
            return
        case 'POST /users/login':
            response.writeHead(401).end()
            return
        case 'GET /missing-route/abc?key=value':
            response.writeHead(404).end()
            return
        default:
            response.writeHead(500).end()
            process.exitCode = 1
    }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
console.log(`127.0.0.1:${server.address().port}`)
process.stdin.resume()
await once(process.stdin, 'end')
