const shell = ['shfmt -w', 'shellcheck --severity=warning -ax']

module.exports = {
    '*.{cjs,js,mjs,mts,ts,tsx}': ['oxlint --fix', 'prettier --write'],
    '*.{json,md,yml,yaml}': ['prettier --write'],
    '*.sh': shell,
    '.husky/*': shell,
    'apps/api/api-docs/specs/*.spec': ['shfmt -w', 'shellcheck --shell=bash --severity=warning'],
    'apps/api/api-docs/common.fixture': [
        'shfmt -w',
        () => 'shellcheck --severity=warning -ax apps/api/api-docs/run.sh'
    ]
}
