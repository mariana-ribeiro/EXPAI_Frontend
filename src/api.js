/**
 * API Service para o Retopo Tool (PolyOptima XAI)
 * Comunicação direta com a API Retopology em Python (FastAPI).
 *
 * Fluxo da API (ver frontend-api.md):
 *   upload → (GNN opcional) → RL → quad final (automático) → imagem → DSS
 *                                 └→ quad de um snapshot (a pedido) → DSS do snapshot
 * RL, quad e DSS são jobs: o POST responde 202 e o estado consulta-se até
 * `done` ou `failed`.
 */

/** Aguarda o carregamento das variáveis de ambiente a partir do .env */
async function ensureConfigReady() {
    if (window.APP_CONFIG_READY && typeof window.APP_CONFIG_READY.then === "function") {
        try {
            await window.APP_CONFIG_READY;
        } catch (_) { }
    }
}

/** Obtém a URL base da API dinamicamente a partir de window.APP_CONFIG */
function getApiBaseUrl() {
    return (window.APP_CONFIG?.API_URL || window.APP_CONFIG?.API_BASE_URL || "").replace(/\/+$/, "");
}

/** Obtém a API Key dinamicamente a partir de window.APP_CONFIG */
function getApiKey() {
    return window.APP_CONFIG?.API_KEY || "";
}

/** Devolve os headers base (autenticação + json accept) */
function baseHeaders(extra = {}) {
    const h = { "Accept": "application/json", ...extra };
    const key = getApiKey();
    if (key) h["X-API-Key"] = key;
    return h;
}

// Compatibilidade retroativa para acesso no window
if (typeof window !== "undefined") {
    try {
        Object.defineProperty(window, "API_BASE_URL", {
            get: getApiBaseUrl,
            configurable: true
        });
        Object.defineProperty(window, "API_KEY", {
            get: getApiKey,
            configurable: true
        });
    } catch (_) { }
}

/* ─── Erros ───────────────────────────────────────────────────────────────
 * A API responde sempre a erros com { "error": "<nome>", "message": "<motivo>" }.
 */
class ApiError extends Error {
    constructor(status, error, message) {
        super(message || error || `Error HTTP ${status}`);
        this.name = "ApiError";
        this.status = status;   // código HTTP (0 = sem ligação)
        this.error = error;     // ex.: "Conflict", "Not Found"
    }
}
window.ApiError = ApiError;

/**
 * English API error descriptions by HTTP status.
 * `detail` é sempre a `message` da API (em inglês), mostrada como pormenor.
 * @returns {{title: string, message: string, hint: string, short: string, detail: string}}
 */
function describeApiError(err) {
    const status = err?.status;
    const code = err?.error;
    const detail = err?.message || String(err ?? "");
    const d = (title, message, hint, short) => ({ title, message, hint, short, detail });

    if (code === "Config") {
        return d("Missing Configuration", detail, "Set API_URL and API_KEY in .env (or env.json).", "Missing configuration");
    }
    if (code === "UploadRejected") {
        return d("Upload Rejected", "The API rejected the file.",
            "Check the file size and try again.", "Upload rejected");
    }
    if (code === "Network" || status === 0 && code !== "Timeout" && code !== "JobFailed") {
        return d("Cannot Connect to API", "Could not reach the server.",
            "Check that the API is running and API_URL in .env is correct.", "Cannot connect to API");
    }
    if (code === "Timeout") {
        return d("Request Timed Out", "The server took too long to respond.",
            "Try again shortly.", "Request timed out");
    }
    if (code === "JobFailed") {
        return d("Server Operation Failed", "The server could not complete this operation.",
            "Try again; if it fails again, try another mesh.", "Server operation failed");
    }
    switch (status) {
        case 401: return d("Invalid API Key", "The API rejected the access key.",
            "Check API_KEY in .env.", "Invalid API key");
        case 404: return d("Not Found", "The mesh or result no longer exists on the server.",
            "Results expire after some time; upload the model again.", "Not found on server");
        case 409: return d("Operation in Progress", "An operation is already running for this mesh, or a required previous step is missing.",
            "Wait for it to finish and try again.", "Mesh busy");
        case 413: return d("File Too Large", "The file exceeds the maximum size accepted by the API.",
            "Reduce the mesh before uploading it.", "File too large");
        case 415: return d("Unsupported Format", "The API does not accept this file type.",
            "Upload an .obj file.", "Unsupported format");
        case 422: return d("Invalid Parameter", "The API rejected a request parameter.",
            "The details below identify the parameter and the reason.", "Invalid parameter");
        case 429: return d("Too Many Requests", "The server is rate-limiting requests.",
            "Wait a moment and try again.", "Too many requests");
        case 503: return d("Service Busy", "The server is currently busy.",
            "Try again shortly.", "Service busy");
        case 507: return d("Server Storage Full", "The server has run out of disk space.",
            "Contact the API administrator.", "Server storage full");
    }
    if (status >= 500) {
        return d("Server Error", "The server encountered an unexpected error.",
            "Try again; if the issue persists, contact the API administrator.", "Server error");
    }
    return d("Error", detail || "An unexpected error occurred.", "", detail || "Error");
}
window.describeApiError = describeApiError;

/**
 * Causa provável de um upload que falhou sem resposta legível (ver uploadModel).
 * @returns {Promise<ApiError>}
 */
async function diagnoseUploadFailure() {
    if (!(await RetopoAPI.checkHealth())) {
        return new ApiError(0, "Network", "Network error uploading the file to the API.");
    }
    try {
        // Pedido autenticado barato: 401 = chave errada; 404 = chave aceite
        await apiRequest("/v1/rl/simplify/00000000-0000-0000-0000-000000000000/status");
    } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
            return new ApiError(401, err.error || "Unauthorized", err.message || "Invalid API key.");
        }
    }
    return new ApiError(0, "UploadRejected",
        "The API is responding and accepts the key, but rejected the upload without a reason (for example, the file may exceed the size limit).");
}

/**
 * Mostra um erro da API no pop-up de erros. `overrides` pode trocar o título,
 * a mensagem ou a dica (ex.: texto específico do contexto).
 */
function showApiError(err, overrides = {}) {
    const info = describeApiError(err);
    const title = overrides.title || info.title;
    const message = overrides.message || info.message;
    const hint = overrides.hint ?? info.hint;
    const errors = info.detail && info.detail !== message ? [info.detail] : [];
    if (window.ErrorModal?.show) {
        window.ErrorModal.show({ title, message, errors, hint: hint || undefined, buttonText: "Got It" });
    } else {
        alert(`${title}: ${message}${errors.length ? `\n\n${errors[0]}` : ""}`);
    }
}
window.showApiError = showApiError;

async function toApiError(response) {
    let error = response.statusText || "";
    let message = `Error HTTP ${response.status}`;
    try {
        const data = await response.json();
        if (typeof data?.error === "string") error = data.error;
        if (typeof data?.message === "string") message = data.message;
    } catch (_) { }
    return new ApiError(response.status, error, message);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const enc = encodeURIComponent;

/** Query string a partir de um objeto, ignorando valores null/undefined. */
function qs(params = {}) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v !== null && v !== undefined && v !== "") p.append(k, String(v));
    }
    const s = p.toString();
    return s ? `?${s}` : "";
}

/**
 * Pedido à API. Lança ApiError se a resposta não for 2xx.
 * @param {string} path  caminho começado por "/" (ex.: "/v1/rl/simplify/<id>/status")
 * @param {RequestInit} init
 * @returns {Promise<Response>}
 */
async function apiRequest(path, init = {}) {
    await ensureConfigReady();
    const baseUrl = getApiBaseUrl();
    if (!baseUrl) {
        throw new ApiError(0, "Config", "API_URL is not configured in .env. Cannot contact the server.");
    }
    let response;
    try {
        response = await fetch(`${baseUrl}${path}`, {
            ...init,
            headers: baseHeaders(init.headers || {})
        });
    } catch (err) {
        throw new ApiError(0, "Network", `Cannot connect to API (${err.message}).`);
    }
    if (!response.ok) throw await toApiError(response);
    return response;
}

const apiJson = async (path, init) => (await apiRequest(path, init)).json();
const apiText = async (path, init) => (await apiRequest(path, init)).text();

/** Object URL de uma imagem da API, ou null se não existir / ainda não estiver pronta. */
async function apiImageUrl(path) {
    try {
        const blob = await (await apiRequest(path)).blob();
        return URL.createObjectURL(blob);
    } catch {
        return null;
    }
}

/**
 * Consulta o estado de um job até `done` ou `failed`.
 * @param {() => Promise<object>} getStatus  devolve o estado atual do job
 * @param {object} opts
 * @param {number} [opts.intervalMs=2000]
 * @param {number} [opts.timeoutMs=0]  0 = sem limite
 * @param {(status: object) => void} [opts.onProgress]  chamado a cada consulta
 * @param {number} [opts.maxTransientErrors=5]  falhas seguidas toleradas (rede / 5xx)
 * @returns {Promise<object>} estado final (status "done" ou "failed")
 */
async function pollJob(getStatus, { intervalMs = 2000, timeoutMs = 0, onProgress, maxTransientErrors = 5 } = {}) {
    const start = Date.now();
    let transientErrors = 0;
    for (;;) {
        let status;
        try {
            status = await getStatus();
            transientErrors = 0;
        } catch (err) {
            // Falhas passageiras durante o polling (rede instável, API a reiniciar,
            // 5xx pontual). Tenta de novo na consulta seguinte.
            const transient = err instanceof ApiError && (err.error === "Network" || err.status >= 500);
            if (!transient || ++transientErrors > maxTransientErrors) throw err;
            await sleep(intervalMs);
            continue;
        }
        if (typeof onProgress === "function") {
            try { onProgress(status); } catch (_) { }
        }
        if (status?.status === "done" || status?.status === "failed") return status;
        if (timeoutMs && Date.now() - start >= timeoutMs) {
            throw new ApiError(0, "Timeout", "Timed out waiting for the job.");
        }
        await sleep(intervalMs);
    }
}

/* ─── Ordem de arranque por malha ─────────────────────────────────────────
 * Os pedidos à mesma malha correm em fila, pela ordem em que foram feitos.
 * A API já não bloqueia pedidos concorrentes, mas recusa (409) um RL se houver
 * quad ou DSS a correr, e um novo RL apaga as análises anteriores. A fila
 * garante uma ordem determinística (ex.: GNN → arranque do RL → DSS).
 * Como RL, quad e DSS respondem 202 logo, cada pedido ocupa a fila pouco tempo.
 * Não há repetição automática em 409: agora significa um conflito real de jobs.
 */
const meshQueues = new Map();

function enqueueMeshTask(meshId, task) {
    const key = String(meshId);
    const previous = meshQueues.get(key) || Promise.resolve();
    const run = previous.then(task);
    const tail = run.catch(() => { });
    meshQueues.set(key, tail);
    tail.then(() => {
        if (meshQueues.get(key) === tail) meshQueues.delete(key);
    });
    return run;
}

/** apiRequest posto na fila da malha. */
function meshRequest(meshId, path, init) {
    return enqueueMeshTask(meshId, () => apiRequest(path, init));
}
const meshJson = async (meshId, path, init) => (await meshRequest(meshId, path, init)).json();
const meshText = async (meshId, path, init) => (await meshRequest(meshId, path, init)).text();


window.RetopoAPI = {
    // ─── Utilitários expostos ───────────────────────────────────────────────
    ApiError,
    pollJob,

    /**
     * Verifica o estado de saúde da API.
     * GET /health
     * @returns {Promise<boolean>} true se online
     */
    checkHealth: async function () {
        try {
            await ensureConfigReady();
            const response = await fetch(`${getApiBaseUrl()}/health`, {
                headers: baseHeaders(),
                signal: AbortSignal.timeout(5000)
            });
            if (!response.ok) return false;
            const data = await response.json();
            return data?.status === "ok";
        } catch {
            return false;
        }
    },

    // ─── Upload / malha limpa ───────────────────────────────────────────────

    /**
     * Upload do modelo High Poly para a API.
     * POST /v1/mesh/upload
     * @param {File} file - Ficheiro nativo (.obj, .ply, .glb)
     * @param {(loaded: number, total: number) => void} [onProgress] progresso do envio
     * @returns {Promise<string>} mesh_id
     */
    uploadModel: function (file, onProgress) {
        return new Promise(async (resolve, reject) => {
            await ensureConfigReady();
            const baseUrl = getApiBaseUrl();
            const apiKey = getApiKey();

            if (!baseUrl) {
                reject(new ApiError(0, "Config", "API_URL is not configured in .env. Cannot contact the server."));
                return;
            }
            if (!apiKey) {
                reject(new ApiError(0, "Config", "API_KEY is not configured in .env."));
                return;
            }

            const xhr = new XMLHttpRequest();
            xhr.open("POST", `${baseUrl}/v1/mesh/upload`);

            xhr.setRequestHeader("X-API-Key", apiKey);
            xhr.setRequestHeader("X-Upload-Size", String(file.size));

            if (typeof onProgress === "function") {
                xhr.upload.onprogress = (e) => {
                    if (e.lengthComputable) onProgress(e.loaded, e.total);
                };
            }

            xhr.onload = () => {
                let data = null;
                try { data = JSON.parse(xhr.responseText); } catch (_) { }

                if (xhr.status >= 200 && xhr.status < 300) {
                    if (!data?.mesh_id) {
                        reject(new ApiError(xhr.status, "InvalidResponse", "The API did not return mesh_id."));
                        return;
                    }
                    resolve(data.mesh_id);
                } else {
                    reject(new ApiError(
                        xhr.status,
                        data?.error || "",
                        data?.message || `Error HTTP ${xhr.status}`
                    ));
                }
            };

            // Upload sem resposta legível (rede, proxy, ligação cortada a meio):
            // dois pedidos pequenos dizem se a API está em baixo, se a chave é
            // recusada ou se foi o upload em si que falhou.
            xhr.onerror = async () => {
                reject(await diagnoseUploadFailure());
            };

            const formData = new FormData();
            formData.append("file", file);
            xhr.send(formData);
        });
    },

    /**
     * Descarrega a malha limpa (a que a GNN e o RL usam).
     * GET /v1/mesh/download/{mesh_id}
     * @returns {Promise<string>} Conteúdo OBJ
     */
    downloadCleanMesh: function (meshId) {
        return meshText(meshId, `/v1/mesh/download/${enc(meshId)}`);
    },

    // ─── GNN ────────────────────────────────────────────────────────────────

    /**
     * Executa a inferência GNN (síncrona: responde quando acaba).
     * POST /v1/gnn/predict/{mesh_id}
     * @returns {Promise<{num_vertices: number, scores_url: string}>}
     */
    predictGNN: function (meshId) {
        return meshJson(meshId, `/v1/gnn/predict/${enc(meshId)}`, { method: "POST" });
    },

    /**
     * Pontuações de importância dos vértices (CSV; a linha i é o i-ésimo vértice da malha limpa).
     * GET /v1/gnn/predict/{mesh_id}/scores
     * @returns {Promise<string>} CSV: vertex_id_clean,x,y,z,importance,predicted_keep
     */
    getGNNScores: function (meshId) {
        return meshText(meshId, `/v1/gnn/predict/${enc(meshId)}/scores`);
    },

    /**
     * Predição GNN + scores numa única entrada da fila, para que outro pedido
     * (ex.: o arranque do RL) não se meta entre os dois.
     * @returns {Promise<string>} CSV dos scores
     */
    predictGNNWithScores: function (meshId) {
        return enqueueMeshTask(meshId, async () => {
            await apiJson(`/v1/gnn/predict/${enc(meshId)}`, { method: "POST" });
            return apiText(`/v1/gnn/predict/${enc(meshId)}/scores`);
        });
    },

    /**
     * Gera o heatmap da GNN no servidor.
     * POST /v1/gnn/predict/{mesh_id}/heatmap
     */
    createGNNHeatmap: function (meshId) {
        return meshJson(meshId, `/v1/gnn/predict/${enc(meshId)}/heatmap`, { method: "POST" });
    },

    /**
     * Descarrega o PLY com cores do heatmap da GNN.
     * GET /v1/gnn/predict/{mesh_id}/heatmap
     * @returns {Promise<ArrayBuffer>}
     */
    getGNNHeatmap: async function (meshId) {
        return (await meshRequest(meshId, `/v1/gnn/predict/${enc(meshId)}/heatmap`)).arrayBuffer();
    },

    // ─── RL (job) ───────────────────────────────────────────────────────────

    /**
     * Arranca a simplificação RL (o quad final corre automaticamente no fim).
     * POST /v1/rl/simplify/{mesh_id} → 202
     * Sem parâmetros: o número de passos e os parâmetros do quad são definidos no servidor.
     * @returns {Promise<object>} estado inicial do job
     */
    startRL: function (meshId) {
        return meshJson(meshId, `/v1/rl/simplify/${enc(meshId)}`, { method: "POST" });
    },

    /**
     * Arranca o RL; se a API responder 409 (ex.: a análise DSS da malha original
     * ainda está a correr), espera e tenta de novo até `waitMs`.
     * Enquanto espera, chama onProgress({ status: "queued", waiting: message }).
     */
    startRLWhenFree: async function (meshId, onProgress, { waitMs = 90000, intervalMs = 2000 } = {}) {
        const start = Date.now();
        for (;;) {
            try {
                return await this.startRL(meshId);
            } catch (err) {
                if (!(err instanceof ApiError) || err.status !== 409 || Date.now() - start >= waitMs) throw err;
                if (typeof onProgress === "function") {
                    try { onProgress({ status: "queued", waiting: err.message }); } catch (_) { }
                }
                await sleep(intervalMs);
            }
        }
    },

    /**
     * Estado do job RL. Enquanto corre: progress = { stage: "simplifying"|"quad", current, total, percent }.
     * Quando done: links = { download, results, actions, snapshots, quad, image }; summary.quad.error se o quad falhou.
     * GET /v1/rl/simplify/{mesh_id}/status
     */
    getRLStatus: function (meshId) {
        return meshJson(meshId, `/v1/rl/simplify/${enc(meshId)}/status`);
    },

    /**
     * Espera pelo fim do RL (e do quad final).
     * @returns {Promise<object>} estado final (status "done" ou "failed")
     */
    waitForRL: function (meshId, onProgress, { intervalMs = 2000, timeoutMs = 0 } = {}) {
        return pollJob(() => this.getRLStatus(meshId), { intervalMs, timeoutMs, onProgress });
    },

    /**
     * Descarrega o OBJ do RL em triângulos (antes do quad).
     * GET /v1/rl/simplify/{mesh_id}
     */
    downloadSimplifiedMesh: function (meshId) {
        return meshText(meshId, `/v1/rl/simplify/${enc(meshId)}`);
    },

    /**
     * Resumo de resultados do RL.
     * GET /v1/rl/simplify/{mesh_id}/results
     */
    getRLResults: function (meshId) {
        return meshJson(meshId, `/v1/rl/simplify/${enc(meshId)}/results`);
    },

    /**
     * Registo de ações do RL.
     * GET /v1/rl/simplify/{mesh_id}/actions
     * @returns {Promise<Array>}
     */
    getRLActions: async function (meshId) {
        const data = await meshJson(meshId, `/v1/rl/simplify/${enc(meshId)}/actions`);
        return Array.isArray(data) ? data : (data.value || []);
    },

    /**
     * Lista de snapshots intermédios; cada item tem accepted_dissolves, faces, image_url e
     * status ("generating" | "ready" | "failed", com error). Consultar de novo enquanto
     * algum estiver "generating".
     * GET /v1/rl/simplify/{mesh_id}/snapshots
     * @returns {Promise<Array>}
     */
    getRLSnapshots: async function (meshId) {
        const data = await meshJson(meshId, `/v1/rl/simplify/${enc(meshId)}/snapshots`);
        return Array.isArray(data) ? data : (data.value || []);
    },

    /**
     * OBJ (triângulos) de um snapshot.
     * GET /v1/rl/simplify/{mesh_id}/snapshots/{accepted_dissolves}
     */
    getRLSnapshot: async function (meshId, acceptedDissolves) {
        const response = await meshRequest(
            meshId,
            `/v1/rl/simplify/${enc(meshId)}/snapshots/${enc(acceptedDissolves)}`
        );
        const contentType = response.headers.get("content-type") || "";
        return contentType.includes("application/json") ? response.json() : response.text();
    },

    /**
     * Compatibilidade com o main.js atual: arranca o RL, espera pelo fim e
     * reproduz o registo de ações através de onRLStep.
     * @param {(status: object) => void} [onProgress] estado do job a cada consulta (stage/percent)
     * @param {(job: object) => void} [onStarted] chamado quando a API aceita o RL (202)
     */
    startRLDecimation: async function (modelId, onRLStep, onComplete, onError, onProgress, onStarted) {
        try {
            const startedJob = await this.startRLWhenFree(modelId, onProgress);
            if (typeof onStarted === "function") {
                try { onStarted(startedJob); } catch (_) { }
            }
            const final = await this.waitForRL(modelId, onProgress);

            if (final.status === "failed") {
                throw new ApiError(500, "JobFailed", final.error || "RL simplification failed.");
            }

            const simplifyResult = { ...(final.summary || {}), job: final };
            if (simplifyResult.quad?.error) {
                console.warn("[RetopoAPI] Final quad conversion failed:", simplifyResult.quad.error);
            }

            let actions = [];
            try {
                actions = await this.getRLActions(modelId);
            } catch (_) { }

            if (Array.isArray(actions) && actions.length > 0) {
                for (let i = 0; i < actions.length; i++) {
                    const act = actions[i];
                    const isAccepted = act.accepted !== false;
                    const actionName = act.action_name || (isAccepted ? "Accepted" : "Rejected");
                    const reason = act.rejection_reason ? ` (${act.rejection_reason})` : "";
                    const facesInfo = act.faces !== undefined ? ` [Faces: ${act.faces}]` : "";

                    if (typeof onRLStep === "function") {
                        onRLStep({
                            step: act.step || (i + 1),
                            progress: Math.min(100, Math.round(((i + 1) / actions.length) * 100)),
                            log_message: `[Step ${act.step || (i + 1)}] ${actionName}${reason}${facesInfo}`,
                            is_critical: !isAccepted,
                            raw_action: act,
                            reward: act.reward !== undefined ? act.reward : null
                        });
                    }
                }
            } else if (typeof onRLStep === "function") {
                onRLStep({
                    step: simplifyResult.steps || 0,
                    progress: 100,
                    log_message: `[Complete] ${simplifyResult.accepted_dissolves || 0} dissolves accepted`,
                    is_critical: false,
                    raw_action: { accepted: true, accepted_dissolves: simplifyResult.accepted_dissolves || 0 }
                });
            }

            if (typeof onComplete === "function") {
                onComplete(simplifyResult);
            }
        } catch (err) {
            console.error("[RetopoAPI] API simplification error:", err);
            if (typeof onError === "function") {
                onError(err);
            } else {
                throw err;
            }
        }
    },

    // ─── Quad (job) ─────────────────────────────────────────────────────────
    // snapshot = null → quad do resultado final (feito automaticamente no fim do RL)
    // snapshot = N    → quad do snapshot N (a pedido; ~1 min ou mais)

    /**
     * POST /v1/quad/{mesh_id}?snapshot=N → 202
     * Os parâmetros do quad (tolerância, método) são definidos no servidor.
     */
    startQuad: function (meshId, snapshot = null) {
        return meshJson(meshId, `/v1/quad/${enc(meshId)}${qs({ snapshot })}`, { method: "POST" });
    },

    /** GET /v1/quad/{mesh_id}?snapshot=N (404 se o quad nunca foi pedido) */
    getQuadStatus: function (meshId, snapshot = null) {
        return meshJson(meshId, `/v1/quad/${enc(meshId)}${qs({ snapshot })}`);
    },

    /** Espera pelo fim do quad. */
    waitForQuad: function (meshId, snapshot = null, onProgress, { intervalMs = 2000, timeoutMs = 0 } = {}) {
        return pollJob(() => this.getQuadStatus(meshId, snapshot), { intervalMs, timeoutMs, onProgress });
    },

    /** OBJ em quads. GET /v1/quad/{mesh_id}/download?snapshot=N (409 se não estiver done) */
    downloadQuadMesh: function (meshId, snapshot = null) {
        return meshText(meshId, `/v1/quad/${enc(meshId)}/download${qs({ snapshot })}`);
    },

    /**
     * PNG da malha em quads como Object URL, ou null se ainda não existir
     * (404 = nunca pedido, 409 = a correr ou falhou).
     * GET /v1/quad/{mesh_id}/image?snapshot=N
     */
    getQuadImageBlobUrl: function (meshId, snapshot = null) {
        return enqueueMeshTask(meshId, () => apiImageUrl(`/v1/quad/${enc(meshId)}/image${qs({ snapshot })}`));
    }
};


/* ═════════════════════════════════════════════════════════════════
 *  MESH QA / DSS API SERVICE
 *  Auditoria de qualidade dos quads (suporta snapshots)
 *   - snapshot = null → quads do resultado final
 *   - snapshot = N    → quads do snapshot N (fazer o quad primeiro)
 *   - snapshot = 0    → malha limpa original (antes/depois)
 * ═════════════════════════════════════════════════════════════════
 */
window.MeshQAAPI = {
    /**
     * Computes or retrieves a DSS report (200). Legacy servers return a job (202).
     * POST /v1/dss/{mesh_id}?snapshot={snapshot}
     * 409 se o quad ainda não existir / estiver a correr (a message diz o que falta).
     */
    createAnalysis: function (meshId, options = {}, snapshot = null, signal = undefined) {
        const body = {
            skip: Array.isArray(options.skip) ? options.skip : [],
            regular_valence: options.regular_valence !== undefined ? parseInt(options.regular_valence, 10) : 0,
            min_angle: options.min_angle !== undefined ? parseFloat(options.min_angle) : 20.0,
            max_angle: options.max_angle !== undefined ? parseFloat(options.max_angle) : 160.0
        };
        return meshJson(meshId, `/v1/dss/${enc(meshId)}${qs({ snapshot })}`, {
            method: "POST",
            signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body)
        });
    },

    /**
     * Estado de uma análise.
     * GET /v1/dss/{mesh_id}?snapshot={snapshot}
     */
    getAnalysisStatus: function (meshId, snapshot = null) {
        return meshJson(meshId, `/v1/dss/${enc(meshId)}${qs({ snapshot })}`);
    },

    /**
     * Resultado detalhado (schema 5: general_metrics, verifications com errors).
     * GET /v1/dss/{mesh_id}/download?snapshot={snapshot}
     * Sem geometria: a malha é o OBJ do quad.
     */
    downloadAnalysisResult: function (meshId, snapshot = null) {
        return meshJson(meshId, `/v1/dss/${enc(meshId)}/download${qs({ snapshot })}`);
    },

    /**
     * O que o visualizador 3D precisa (não é a análise): faces a pintar por
     * verificação, per_face, per_vertex e edge_flow.
     * GET /v1/dss/{mesh_id}/viewer?snapshot={snapshot}
     */
    getAnalysisViewer: function (meshId, snapshot = null) {
        return meshJson(meshId, `/v1/dss/${enc(meshId)}/viewer${qs({ snapshot })}`);
    },

    /**
     * O que quer dizer cada campo e como corrigir cada erro (igual para todas as malhas).
     * GET /v1/dss/dictionary
     */
    getDSSDictionary: function () {
        return apiJson("/v1/dss/dictionary");
    },

    /**
     * Returns the completed report directly; polls only legacy job responses.
     */
    runFullAnalysis: async function (meshId, options = {}, snapshot = null, onStatusUpdate = null, timeoutMs = 120000) {
        const controller = new AbortController();
        const timer = timeoutMs ? setTimeout(() => controller.abort(), timeoutMs) : null;
        let response;
        try {
            if (typeof onStatusUpdate === "function") onStatusUpdate({ status: "running" });
            response = await this.createAnalysis(meshId, options, snapshot, controller.signal);
        } catch (err) {
            if (controller.signal.aborted) {
                throw new ApiError(0, "Timeout", `Analysis timed out (${Math.round(timeoutMs / 1000)} seconds).`);
            }
            throw err;
        } finally {
            if (timer !== null) clearTimeout(timer);
        }
        if (Array.isArray(response?.verifications)) {
            const completed = { status: "done", summary: response, result: response };
            if (typeof onStatusUpdate === "function") onStatusUpdate(completed);
            return completed;
        }
        if (response?.status === "done" || response?.status === "failed") return response;
        try {
            return await pollJob(() => this.getAnalysisStatus(meshId, snapshot), {
                intervalMs: 2000,
                timeoutMs,
                onProgress: onStatusUpdate
            });
        } catch (err) {
            if (err instanceof ApiError && err.error === "Timeout") {
                throw new ApiError(0, "Timeout", `Analysis timed out (${Math.round(timeoutMs / 1000)} seconds).`);
            }
            throw err;
        }
    },

    /**
     * Carrega as fixtures de teste locais
     */
    loadLocalFixtures: async function () {
        const [statRes, resRes, objRes] = await Promise.all([
            fetch("fixtures/status.json"),
            fetch("fixtures/result.json"),
            fetch("fixtures/simplified.obj")
        ]);

        if (!statRes.ok || !resRes.ok || !objRes.ok) {
            throw new Error("Could not load local fixture files.");
        }

        const status = await statRes.json();
        const result = await resRes.json();
        const objText = await objRes.text();

        return { status, result, objText };
    }
};
