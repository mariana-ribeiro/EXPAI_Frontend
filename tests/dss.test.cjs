const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = name => fs.readFileSync(path.join(__dirname, '../src', name), 'utf8');
const report = {
    schema_version: 6,
    general_metrics: { faces: 4, vertices: 4, tris: 4, quads: 0, ngons: 0, is_watertight: true },
    verdict: { status: 'ok', error_faces: 0, warning_faces: 0 },
    verifications: [],
    warnings: [],
};

function apiContext(fetch) {
    const context = vm.createContext({
        window: { APP_CONFIG: { API_URL: 'https://api.example.test', API_KEY: 'test-key' } },
        fetch, AbortController, setTimeout, clearTimeout, URLSearchParams, console,
    });
    vm.runInContext(source('api.js'), context);
    return context;
}

for (const snapshot of [null, 0, 25]) {
    test(`direct DSS report avoids legacy GET requests (snapshot ${snapshot})`, async () => {
        const calls = [];
        const context = apiContext(async (url, init) => {
            calls.push({ url, init });
            return { ok: true, json: async () => report };
        });
        const progress = [];
        const result = await context.window.MeshQAAPI.runFullAnalysis('mesh', {}, snapshot, s => progress.push(s.status));
        assert.equal(calls.length, 1);
        assert.equal(calls[0].init.method, 'POST');
        assert.equal(calls[0].url, `https://api.example.test/v1/dss/mesh${snapshot === null ? '' : `?snapshot=${snapshot}`}`);
        assert.equal(JSON.parse(calls[0].init.body).regular_valence, 0);
        assert.equal(result.status, 'done');
        assert.equal(result.result, report);
        assert.deepEqual(progress, ['running', 'done']);
    });
}

test('legacy job responses still poll for completion', async () => {
    const methods = [];
    const context = apiContext(async (url, init) => {
        methods.push(init.method || 'GET');
        return { ok: true, json: async () => init.method === 'POST' ? { status: 'queued' } : { status: 'done', summary: report } };
    });
    const result = await context.window.MeshQAAPI.runFullAnalysis('mesh');
    assert.equal(result.status, 'done');
    assert.deepEqual(methods, ['POST', 'GET']);
});

test('direct analysis requests time out instead of waiting indefinitely', async () => {
    const context = apiContext((url, init) => new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }));
    await assert.rejects(context.window.MeshQAAPI.runFullAnalysis('mesh', {}, null, null, 10),
        error => error.error === 'Timeout');
});

function qaContext(api) {
    const elements = new Map();
    const element = id => {
        if (!elements.has(id)) elements.set(id, { textContent: '', innerHTML: '', style: {} });
        return elements.get(id);
    };
    const context = vm.createContext({
        window: { MeshQAAPI: api, addEventListener() {}, describeApiError: error => ({ title: 'Server Error', detail: error.message }) },
        document: { getElementById: element },
        THREE: { Vector2: class {}, Vector3: class {}, Raycaster: class {}, Color: class {} },
        console: { warn() {}, info() {} },
    });
    vm.runInContext(source('qa.js'), context);
    return { context, element };
}

test('direct reports populate DSS without the removed download endpoint', async () => {
    const { context, element } = qaContext({
        runFullAnalysis: async () => ({ status: 'done', summary: report, result: report }),
        getAnalysisViewer: async () => ({}),
        downloadAnalysisResult: () => { throw new Error('Legacy download must not be called'); },
    });
    await context.window.MeshQA.runAnalysis('mesh', 0);
    assert.equal(context.window.MeshQA.state.resultData.schema_version, 6);
    assert.equal(element('qa-header-status').textContent, 'Complete');
    assert.equal(element('dss-drawer-status').textContent, 'Complete');
});

for (const failure of ['request', 'job']) {
    test(`${failure} failures update both DSS panels and display errors as text`, async () => {
        const message = 'DSS failed <example>';
        const { context, element } = qaContext({
            runFullAnalysis: async () => {
                if (failure === 'request') throw new Error(message);
                return { status: 'failed', error: message };
            },
        });
        await context.window.MeshQA.runAnalysis('mesh', 0);
        for (const id of ['qa-header-status', 'dss-drawer-status']) assert.equal(element(id).textContent, 'Failed');
        for (const id of ['qa-header-verdict', 'dss-drawer-verdict']) {
            assert.match(element(id).textContent, /DSS failed <example>/);
        }
    });
}
