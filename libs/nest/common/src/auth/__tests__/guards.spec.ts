import { verify } from 'argon2'
import { ServiceUnavailableException } from '@nestjs/common'
import { Auth, JwtVerifier, PasswordHasher, Public } from '#common/auth'
import { BearerOnlyGuard, createGuardsFixture, type GuardsFixture } from './guards.fixture.js'

vi.mock('argon2', { spy: true })

describe('AuthGuard', () => {
    let fix: GuardsFixture

    beforeEach(async () => {
        fix = await createGuardsFixture()
    })

    afterEach(async () => {
        await fix.teardown()
    })

    it('@UseGuards로 등록한 가드는 JWT 검증기가 중단되면 401을 반환한다', async () => {
        vi.spyOn(JwtVerifier.prototype, 'verify').mockRejectedValueOnce(
            new ServiceUnavailableException()
        )
        const token = fix.jwtService.sign({ userId: 'user-1' })
        await fix.httpClient
            .get('/bearer/protected')
            .headers({ Authorization: `Bearer ${token}` })
            .unauthorized()
    })

    describe('유효한 JWT를 Basic 방식으로 보내면', () => {
        it.each(['/bearer/protected', '/optional'])('%s 요청에 401을 반환한다', async (path) => {
            const token = await fix.jwtService.signAsync({ userId: 'user-1' })
            await fix.httpClient
                .get(path)
                .headers({ Authorization: `Basic ${token}` })
                .unauthorized()
        })
    })

    describe('유효한 토큰이 있으면', () => {
        it.each([
            ['/bearer/protected', 'Bearer'],
            ['/bearer/protected', 'bearer'],
            ['/optional', 'Bearer']
        ])('%s는 %s 토큰의 사용자 정보를 반환한다', async (path, scheme) => {
            const user = { userId: 'user-1' }
            const token = await fix.jwtService.signAsync(user)
            await fix.httpClient
                .get(path)
                .headers({ Authorization: `${scheme} ${token}` })
                .ok({ expected: { user: expect.objectContaining(user) } })
        })
    })

    describe('인증이 선택 사항이고 Authorization 헤더가 없으면', () => {
        it.each(['/bearer/optional-route', '/optional'])(
            '%s는 user에 null을 반환한다',
            async (path) => {
                await fix.httpClient.get(path).ok({ expected: { user: null } })
            }
        )
    })

    describe('Bearer 전용', () => {
        describe('토큰 서명은 유효하지만 사용자 ID가 숫자이면', () => {
            let headers: { Authorization: string }

            beforeEach(async () => {
                const token = await fix.jwtService.signAsync({ userId: 123 })
                headers = { Authorization: `Bearer ${token}` }
            })

            it('401을 반환한다', async () => {
                await fix.httpClient.get('/bearer/protected').headers(headers).unauthorized()
            })
        })

        describe('Authorization 헤더가 없으면', () => {
            it('401을 반환한다', async () => {
                await fix.httpClient.get('/bearer/protected').unauthorized()
            })
        })

        describe('토큰 문자열이 깨져 있으면', () => {
            const invalidTokenHeaders = { Authorization: 'Bearer invalid-token' }

            it('401을 반환한다', async () => {
                await fix.httpClient
                    .get('/bearer/protected')
                    .headers(invalidTokenHeaders)
                    .unauthorized()
            })
        })

        describe('토큰이 만료되었으면', () => {
            let headers: { Authorization: string }

            beforeEach(async () => {
                const expired = await fix.jwtService.signAsync(
                    { userId: 'user-1' },
                    { expiresIn: '-1s' }
                )
                headers = { Authorization: `Bearer ${expired}` }
            })

            it('401을 반환한다', async () => {
                await fix.httpClient.get('/bearer/protected').headers(headers).unauthorized()
            })
        })

        describe('Authorization 헤더의 Bearer 뒤에 토큰이 없으면', () => {
            const headersWithoutToken = { Authorization: 'Bearer ' }

            it('401을 반환한다', async () => {
                // Node의 HTTP 파서가 헤더 끝 공백을 제거하므로 가드에는 "Bearer"만 전달된다.
                await fix.httpClient
                    .get('/bearer/protected')
                    .headers(headersWithoutToken)
                    .unauthorized()
            })
        })

        describe('인증 정보 없이 @Public 경로를 요청하면', () => {
            it('200을 반환한다', async () => {
                await fix.httpClient.get('/bearer/public').ok()
            })
        })

        describe('만료된 토큰으로 @OptionalAuth 경로를 요청하면', () => {
            let headers: { Authorization: string }

            beforeEach(async () => {
                const expired = await fix.jwtService.signAsync(
                    { userId: 'user-1' },
                    { expiresIn: '-1s' }
                )
                headers = { Authorization: `Bearer ${expired}` }
            })

            it('401을 반환한다', async () => {
                await fix.httpClient.get('/bearer/optional-route').headers(headers).unauthorized()
            })
        })
    })

    describe('Optional', () => {
        describe('토큰 문자열이 깨져 있으면', () => {
            const invalidTokenHeaders = { Authorization: 'Bearer invalid-token' }

            it('일반 경로는 401을 반환한다', async () => {
                await fix.httpClient.get('/optional').headers(invalidTokenHeaders).unauthorized()
            })

            it('@Public 경로는 200을 반환한다', async () => {
                await fix.httpClient.get('/optional/public').headers(invalidTokenHeaders).ok()
            })
        })

        describe('토큰이 만료되었으면', () => {
            let headers: { Authorization: string }

            beforeEach(async () => {
                const expired = await fix.jwtService.signAsync(
                    { userId: 'user-1' },
                    { expiresIn: '-1s' }
                )
                headers = { Authorization: `Bearer ${expired}` }
            })

            it('401을 반환한다', async () => {
                await fix.httpClient.get('/optional').headers(headers).unauthorized()
            })
        })
    })
})

describe('RequireExplicitAuthGuard', () => {
    let fix: GuardsFixture

    beforeEach(async () => {
        fix = await createGuardsFixture('global')
    })

    afterEach(async () => {
        await fix.teardown()
    })

    function bearer(payload: object) {
        return { Authorization: `Bearer ${fix.jwtService.sign(payload)}` }
    }

    it('인증 정책을 선언하지 않으면 유효한 토큰을 보내도 403을 반환한다', async () => {
        await fix.httpClient
            .get('/undeclared')
            .headers(bearer({ userId: 'user-1' }))
            .forbidden()
    })

    it('@OptionalAuth에 가드를 지정하지 않으면 403을 반환한다', async () => {
        await fix.httpClient.get('/no-guards').forbidden()
    })

    it.each(['/required', '/override-optional', '/override-public'])(
        '%s에 적용된 정책이 @Auth이면 토큰이 없을 때 401을 반환한다',
        async (path) => {
            await fix.httpClient.get(path).unauthorized()
        }
    )

    it('@Public 메서드는 잘못된 토큰을 보내도 200을 반환한다', async () => {
        await fix.httpClient.get('/public').headers({ Authorization: 'Bearer invalid' }).ok()
    })

    it('@OptionalAuth 메서드는 토큰이 없으면 user에 null을 반환한다', async () => {
        await fix.httpClient.get('/optional').ok({ expected: { user: null } })
    })

    it('선택 인증에서 Authorization 헤더의 값이 비어 있으면 401을 반환한다', async () => {
        await fix.httpClient.get('/optional').headers({ Authorization: '' }).unauthorized()
    })

    it('JWT 본문의 JSON이 깨졌으면 401을 반환한다', async () => {
        const [header, , signature] = fix.jwtService.sign({ userId: 'user-1' }).split('.')
        const malformed = Buffer.from('{').toString('base64url')
        await fix.httpClient
            .get('/optional')
            .headers({ Authorization: `Bearer ${header}.${malformed}.${signature}` })
            .unauthorized()
    })

    it.each([
        { path: '/required', payload: { adminId: 'admin-1' } },
        { path: '/optional', payload: { userId: 'user-1' } }
    ])(
        '$path 요청에서 두 번째 가드만 인증에 성공하면 해당 인증 정보를 반환한다',
        async ({ path, payload }) => {
            await fix.httpClient
                .get(path)
                .headers(bearer(payload))
                .ok({ expected: { user: expect.objectContaining(payload) } })
        }
    )

    it.each(['/required', '/optional'])(
        '%s에서 모든 가드가 토큰을 거부하면 401을 반환한다',
        async (path) => {
            await fix.httpClient
                .get(path)
                .headers(bearer({ userId: 'unknown' }))
                .unauthorized()
        }
    )

    it('사용자 인증에 먼저 성공하면 관리자 인증 서비스가 중단되어도 사용자 정보를 반환한다', async () => {
        const payload = { userId: 'user-1', adminId: 'unavailable' }
        await fix.httpClient
            .get('/required')
            .headers(bearer(payload))
            .ok({ expected: { user: expect.objectContaining(payload) } })
    })

    it('관리자 인증에서 장애가 발생하면 사용자 토큰이 유효해도 503을 반환한다', async () => {
        await fix.httpClient
            .get('/optional')
            .headers(bearer({ userId: 'user-1', adminId: 'unavailable' }))
            .serviceUnavailable()
    })

    it('JWT 검증기가 중단되면 두 번째 가드의 토큰이 유효해도 503을 반환한다', async () => {
        vi.spyOn(JwtVerifier.prototype, 'verify').mockRejectedValueOnce(
            new ServiceUnavailableException()
        )
        await fix.httpClient
            .get('/required')
            .headers(bearer({ adminId: 'admin-1' }))
            .serviceUnavailable()
    })
})

it('같은 컨트롤러에 @Public과 @Auth를 선언하면 TypeError를 던진다', () => {
    @Public()
    class ConflictingController {}

    expect(() => Auth(BearerOnlyGuard)(ConflictingController)).toThrow(TypeError)
})

describe('PasswordHasher', () => {
    it('비밀번호를 해시하면 19MiB·2회·병렬도 1인 Argon2id 해시를 반환한다', async () => {
        const hashed = await PasswordHasher.hash('password')

        expect(hashed).toMatch(/^\$argon2id\$v=19\$/)
        expect(hashed.split('$')[3]?.split(',').sort()).toEqual(['m=19456', 'p=1', 't=2'])
    })
    it('같은 비밀번호를 두 번 해시하면 서로 다른 해시를 반환하고 둘 다 검증할 수 있다', async () => {
        const first = await PasswordHasher.hash('password')
        const second = await PasswordHasher.hash('password')
        expect(first).not.toBe(second)
        expect(await PasswordHasher.verify('password', first)).toBe(true)
        expect(await PasswordHasher.verify('password', second)).toBe(true)
    })
    describe.each([
        { label: 'ASCII', prefix: 'a'.repeat(72) },
        { label: '한글', prefix: '가'.repeat(24) },
        { label: '이모지', prefix: '🌱'.repeat(18) }
    ])('$label 비밀번호의 처음 72바이트가 같고 그 뒤가 다르면', ({ prefix }) => {
        let digest: string
        beforeEach(async () => {
            digest = await PasswordHasher.hash(`${prefix}original`)
        })
        it('원래 비밀번호만 검증을 통과한다', async () => {
            expect(await PasswordHasher.verify(`${prefix}original`, digest)).toBe(true)
            expect(await PasswordHasher.verify(`${prefix}different`, digest)).toBe(false)
        })
    })
    it('입력한 비밀번호가 저장된 해시와 일치하지 않으면 false를 반환한다', async () => {
        const hash = await PasswordHasher.hash('password')
        expect(await PasswordHasher.verify('wrong', hash)).toBe(false)
    })
    describe('계정에 저장된 비밀번호 해시가 없으면', () => {
        it.each(['wrong', 'timing-equalization-only'])(
            '"%s"를 검증하면 실제 해시와 비교하고 false를 반환한다',
            async (password) => {
                const compare = vi.mocked(verify)
                compare.mockClear()
                expect(await PasswordHasher.verify(password, undefined)).toBe(false)
                expect(compare).toHaveBeenCalledExactlyOnceWith(
                    expect.stringMatching(/^\$argon2id\$/),
                    password
                )
            }
        )
    })
})
