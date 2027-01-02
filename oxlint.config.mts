import { builtinModules } from 'node:module'
import { resolve } from 'node:path'
import { defineConfig } from 'oxlint'

const apiDir = resolve(import.meta.dirname, 'apps/api')
const layers = ['gateway', 'view', 'application', 'core', 'infrastructure']
const domainLayers = ['application', 'core', 'infrastructure']
const layerTypes = (layer: string) => [layer, `${layer}-barrel`]
const nodeBuiltinModules = [
    ...new Set(builtinModules.map((name) => name.replace(/^node:/, '').split('/')[0]))
]
const apiDependencyOptions = {
    packageDir: apiDir,
    development: false,
    ignore: [
        '^\\.',
        `^(?:node:)?(?:${nodeBuiltinModules.join('|')})(?:/.*)?$`,
        `^#(?:${[...layers, 'config', 'dtos'].join('|')})$`
    ]
}
const integrationImports = [
    'mongodb',
    'mongodb/**',
    'ioredis',
    'ioredis/**',
    'argon2',
    'argon2/**',
    '@nestjs/jwt',
    '@nestjs/jwt/**',
    '@nats-io/**',
    '@restatedev/**',
    '@aws-sdk/**'
]
const integrationImportRestrictions = [
    {
        group: integrationImports,
        message: '외부 연동은 @mannercode/nest-common의 공개 API를 사용하세요.'
    },
    {
        group: ['@mannercode/nest-common'],
        importNames: [
            'MongoObjectId',
            'StoredDocument',
            'objectId',
            'objectIds',
            'newObjectId',
            'mongoToPublic',
            'mongoArrayToPublic'
        ],
        message: '문서 ID는 문자열로 사용하고 ObjectId 변환은 common Repository에 맡기세요.'
    }
]

function testImportRestrictions(allowedHelperIndexes: string[] = []) {
    return {
        patterns: [
            {
                group: [
                    '**/../**',
                    '!../index.js',
                    ...allowedHelperIndexes,
                    '#api/services/**',
                    '#common/*.js',
                    '#common/*/**'
                ],
                message: '다른 모듈의 서비스와 타입은 그 모듈의 공개 진입점에서 가져오세요.'
            }
        ]
    }
}

export default defineConfig({
    plugins: ['typescript', 'unicorn', 'oxc'],
    jsPlugins: ['eslint-plugin-boundaries', 'eslint-plugin-allowed-dependencies'],
    categories: { correctness: 'error' },

    settings: {
        // 루트에서 검사할 때 src/services 패턴은 apps/api/src/services를 가리켜야 한다.
        'boundaries/root-path': apiDir,
        'boundaries/include': ['src/**/*.ts'],
        'boundaries/ignore': ['**/__tests__/**'],
        'boundaries/flag-as-external': { unresolvableAlias: false },
        'boundaries/additional-dependency-nodes': [
            { selector: 'TSImportType > Literal', kind: 'type', name: 'import' },
            { selector: 'TSExternalModuleReference > Literal', kind: 'value', name: 'require' }
        ],
        'boundaries/files': [{ category: 'app', pattern: ['src/*.ts', 'src/modules/**/*.ts'] }],
        'boundaries/elements': [
            { type: 'config', pattern: 'src/config' },
            { type: 'dtos', pattern: 'src/dtos' },
            { type: 'gateway', pattern: 'src/services/gateway' },
            { type: 'view', pattern: 'src/services/view/*/*', capture: ['client', 'domain'] },
            ...domainLayers.map((layer) => ({
                type: layer,
                pattern: `src/services/${layer}/*`,
                capture: ['domain']
            })),
            // 계층의 index.ts는 각 도메인의 공개 API를 모아 내보낸다.
            // 도메인이 다시 자기 계층의 index.ts에서 가져오면 순환 의존이 생긴다.
            ...layers
                .filter((layer) => layer !== 'gateway')
                .map((layer) => ({ type: `${layer}-barrel`, pattern: `src/services/${layer}` }))
        ],
        'import/resolver': { typescript: { project: resolve(apiDir, 'tsconfig.json') } }
    },

    rules: { 'typescript/no-explicit-any': 'off' },
    env: { node: true },
    ignorePatterns: ['**/_output/**', '**/.next/**', '**/coverage/**'],
    overrides: [
        {
            files: ['apps/*/src/**/*.{ts,tsx}'],
            excludeFiles: ['**/__tests__/**'],
            rules: { 'no-throw-literal': 'error', 'prefer-promise-reject-errors': 'error' }
        },
        {
            files: ['apps/api/{src,scripts}/**/*.ts'],
            rules: { 'allowed-dependencies/dependencies': ['error', apiDependencyOptions] }
        },
        {
            files: ['apps/api/src/**/__tests__/**/*.ts', 'apps/api/vitest.setup.ts'],
            rules: {
                'allowed-dependencies/dependencies': [
                    'error',
                    {
                        ...apiDependencyOptions,
                        development: true,
                        ignore: [
                            ...apiDependencyOptions.ignore,
                            '^#test-helpers$',
                            '^#api/(app\\.module|bootstrap|main|development)$'
                        ]
                    }
                ]
            }
        },
        {
            files: ['apps/api/src/**/*.ts'],
            excludeFiles: ['apps/api/src/**/__tests__/**/*.ts'],
            rules: {
                'boundaries/no-unknown-files': 'error',
                'boundaries/no-unknown-dependencies': 'error',
                'no-restricted-imports': ['error', { patterns: integrationImportRestrictions }],
                'boundaries/dependencies': [
                    'error',
                    {
                        default: 'disallow',
                        policies: [
                            {
                                from: { file: { categories: 'app' } },
                                allow: { to: { file: { categories: 'app' } } }
                            },
                            {
                                from: { file: { categories: 'app' } },
                                allow: {
                                    to: {
                                        element: {
                                            type: ['config', ...layers.flatMap(layerTypes)],
                                            fileInternalPath: 'index.ts'
                                        }
                                    }
                                }
                            },
                            {
                                from: { element: { type: layers.flatMap(layerTypes) } },
                                allow: {
                                    to: {
                                        element: {
                                            type: ['config', 'dtos'],
                                            fileInternalPath: 'index.ts'
                                        }
                                    }
                                }
                            },
                            ...layers
                                .slice(0, -1)
                                .map((layer, index) => ({
                                    from: { element: { type: layerTypes(layer) } },
                                    allow: {
                                        to: {
                                            element: {
                                                type: layers.slice(index + 1).flatMap(layerTypes),
                                                fileInternalPath: 'index.ts'
                                            }
                                        }
                                    }
                                })),
                            ...layers
                                .filter((layer) => layer !== 'gateway')
                                .map((layer) => ({
                                    from: { element: { type: `${layer}-barrel` } },
                                    allow: {
                                        to: {
                                            element: { type: layer, fileInternalPath: 'index.ts' }
                                        }
                                    }
                                }))
                        ]
                    }
                ]
            }
        },
        {
            files: ['apps/api/src/services/**/*.ts'],
            excludeFiles: ['apps/api/src/**/__tests__/**/*.ts', '**/*.repository.ts'],
            rules: {
                'no-restricted-imports': [
                    'error',
                    {
                        patterns: [
                            ...integrationImportRestrictions,
                            {
                                group: ['@mannercode/nest-common'],
                                importNames: [
                                    'isDuplicateKeyError',
                                    'MongoHardDeleteRepository',
                                    'MongoSoftDeleteRepository',
                                    'MongoConnection'
                                ],
                                message:
                                    'MongoDB 오류 판별과 세션 관리는 Repository에서 처리하세요.'
                            }
                        ]
                    }
                ]
            }
        },
        {
            files: [
                'apps/api/src/**/__tests__/**/*.ts',
                'apps/api/vitest.setup.ts',
                'libs/**/src/**/__tests__/**/*.ts'
            ],
            // 루트에서 켜면 correctness 분류의 다른 Vitest 규칙까지 활성화된다.
            plugins: ['typescript', 'unicorn', 'oxc', 'vitest'],
            rules: {
                'no-restricted-imports': ['error', testImportRestrictions()],
                'vitest/no-focused-tests': 'error',
                'vitest/no-disabled-tests': 'error',
                'vitest/valid-expect': 'error',
                'vitest/no-identical-title': 'error'
            }
        },
        {
            files: ['apps/api/src/__tests__/helpers/**/*.ts'],
            rules: {
                'no-restricted-imports': ['error', testImportRestrictions(['!../assets/index.js'])]
            }
        },
        {
            files: ['apps/web/src/**/*.{ts,tsx}'],
            plugins: ['jsx-a11y', 'nextjs', 'react'],
            rules: {
                'react/rules-of-hooks': 'error',
                'jsx-a11y/alt-text': 'error',
                'nextjs/no-img-element': 'error'
            },
            env: { browser: true, node: true }
        },
        {
            files: ['libs/nest/common/src/utils/__tests__/byte.spec.ts'],
            rules: { 'oxc/number-arg-out-of-range': 'off' }
        }
    ]
})
