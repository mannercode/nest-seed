const shell = ['shfmt -w', 'shellcheck -S warning -ax']

module.exports = {
    '*.{cjs,js,mjs,mts,ts,tsx}': ['oxlint --fix', 'prettier -w'],
    '*.{json,md,yml,yaml}': ['prettier -w'],
    '*.sh': shell,
    '.husky/*': shell,
    'apps/api/api-docs/specs/*.spec': ['shfmt -w', 'shellcheck -s bash -S warning'],
    'apps/api/api-docs/common.fixture': [
        'shfmt -w',
        () => 'shellcheck -S warning -ax apps/api/api-docs/run.sh'
    ]
}
