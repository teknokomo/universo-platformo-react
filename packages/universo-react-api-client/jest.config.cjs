module.exports = {
    displayName: 'api-client',
    rootDir: __dirname,
    roots: ['<rootDir>/src'],
    testEnvironment: 'node',
    testMatch: ['**/__tests__/**/*.test.[tj]s?(x)', '**/?(*.)+(spec|test).[tj]s?(x)'],
    transform: {
        '^.+\\.(ts|tsx)$': [
            'ts-jest',
            {
                tsconfig: {
                    target: 'ES2020',
                    isolatedModules: true,
                    module: 'commonjs',
                    lib: ['ES2020', 'DOM'],
                    esModuleInterop: true,
                    skipLibCheck: true,
                    types: ['node']
                }
            }
        ]
    },
    modulePathIgnorePatterns: ['<rootDir>/dist']
}
