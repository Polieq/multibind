export class TestSuite {
    constructor(name) {
        this.name = name;
        this._cases = [];
    }

    test(description, fn) {
        this._cases.push({description, fn});
    }

    run() {
        let passed = 0;
        let failed = 0;

        for (const {description, fn} of this._cases) {
            try {
                fn();
                passed++;
                print(`  PASS  ${this.name} :: ${description}`);
            } catch (err) {
                failed++;
                print(`  FAIL  ${this.name} :: ${description}`);
                print(`        ${err.message}`);
            }
        }

        return {passed, failed};
    }
}

export function assert(condition, message = 'Assertion failed') {
    if (!condition)
        throw new Error(message);
}

export function assertEqual(actual, expected, message = '') {
    if (actual !== expected) {
        const prefix = message ? `${message}: ` : '';
        throw new Error(`${prefix}expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
}

export function assertDeepEqual(actual, expected, message = '') {
    const a = JSON.stringify(actual);
    const b = JSON.stringify(expected);
    if (a !== b) {
        const prefix = message ? `${message}: ` : '';
        throw new Error(`${prefix}expected ${b}, got ${a}`);
    }
}
