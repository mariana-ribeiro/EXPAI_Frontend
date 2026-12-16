# Retopo Tool — Frontend

Web interface for simplifying 3D meshes with the EXPAI API. Upload an `.obj` file to inspect:

- **GNN** — a vertex importance heatmap;
- **RL** — a mesh simplified by a reinforcement learning agent and converted to quads;
- **Snapshots** — intermediate RL states, with quad meshes and renders generated on demand;
- **DSS** — topology quality audits of the original mesh, final mesh, and individual snapshots.

The interface is English-only, using American English (`en-US`) and technical terminology for 3D workflows. Numeric grouping uses the US locale regardless of browser language.

The frontend uses plain JavaScript with no build step: HTML, CSS, and Three.js (r128) loaded from a CDN.

## Requirements

- A running EXPAI API (for example, at `http://localhost:8001`), with the frontend origin listed in `CORS_ALLOWED_ORIGINS`.
- A valid API key.
- A static HTTP server (VS Code Live Server, `python -m http.server`, nginx, etc.). Opening `index.html` directly from disk does not work.

## Configuration

The frontend reads `API_URL` and `API_KEY` from `env.json` or `.env` in the project root (next to `src/`). `API_BASE_URL` is also accepted as an alias for `API_URL`. The loader checks `env.json` first; when it contains both values, `.env` is not read. Both files are listed in `.gitignore`.

```powershell
Copy-Item .env.example .env
```

```dotenv
API_URL=http://localhost:8001
API_KEY=your-api-key
```

If either value is missing, the application displays a "Configuration Error" dialog on startup.

## Running Locally

Serve the project root, including the configuration files one directory above `src/`, and open `/src/`:

```powershell
python -m http.server 5500 --bind 127.0.0.1
```

Open http://localhost:5500/src/. The same address applies when using VS Code Live Server on that port.

If you open the parent `EXPAI` directory in VS Code, the address is
`http://127.0.0.1:5500/EXPAI_Frontend/src/`. Keep the
`liveServer.settings.ignoreFiles` configuration in `EXPAI/.vscode/settings.json`,
which excludes `EXPAI_API` from file watching. The API writes uploads and job
states to `storage/`; without that exclusion, Live Server may reload the page
during processing and lose the active mesh. Restart Live Server after changing
this configuration.

In this mode, the browser can access `env.json` / `.env`, so **the API key is visible** to anyone who opens the site. This setup is intended for development; use Docker for deployment.

## Docker

The nginx image serves `src/` and **proxies API requests** through `/api/`. nginx adds `X-API-Key` to each request, keeping the key on the server and out of the browser. Because the browser only contacts the same origin, API CORS configuration is unnecessary in this setup.

`compose.yaml` reads these values from the root `.env`:

| Variable | Purpose |
|---|---|
| `API_KEY` | Required API key |
| `API_UPSTREAM` | API address reachable from the container; defaults to `http://host.docker.internal:8001` (the local API) |

```powershell
docker compose up -d --build
```

The site is available at http://localhost:8080. At startup, the container generates `/env.json` with `API_URL=/api` and without the real API key.

Relevant files: `Dockerfile`, `compose.yaml`, and `docker/` (nginx configuration and the script that generates `env.json`).

The proxy hides the key but does not restrict access to the site. Anyone who can open the site can use the API through it; protect a public deployment with authentication.

## Application Workflow

1. **Upload** an `.obj` file. The API cleans the mesh by welding vertices and removing duplicate and degenerate faces; the "Original (High)" view then displays the cleaned mesh.
2. **GNN** runs first and provides the vertex importance heatmap.
3. **RL** follows, displaying actual job progress. The API runs one RL job at a time; when busy, the interface displays "Queued on server...".
4. **Final quad conversion** runs automatically on the RL result; the "Optimized (Low)" view displays the resulting mesh.
5. **DSS** audits the original mesh (`snapshot=0`), the final mesh, and individual snapshots on demand. The analysis request returns the full report directly; visualization data is fetched separately from `/viewer`. Legacy job-based API responses are also supported.
6. **Snapshots**, available in "Decimation Report", provide intermediate quad meshes, renders, and loading into the 3D viewport. Failed snapshot generation can be retried.

RL typically takes 20–40 minutes (50,000 steps, set by the API model). For testing, the local API accepts `RL_MAX_STEPS` (for example, `2000`) in its `.env.local`, reducing each RL run to approximately one minute.

## Project Structure

| File | Purpose |
|---|---|
| `src/index.html` | Page and layout |
| `src/styles.css` | Styles |
| `src/config.js` | Loading `API_URL` / `API_KEY` |
| `src/api.js` | API requests: RL and quad jobs, direct DSS reports, legacy DSS polling, per-mesh queue, and errors (`ApiError`, English messages by HTTP status) |
| `src/main.js` | 3D viewport, upload, GNN, RL, snapshots, and export |
| `src/qa.js` | DSS audits and their interface |
| `src/error-modal.js` | Reusable error dialog |
| `src/fixtures/` | Sample DSS results for testing the interface without the API |
| `frontend-api.md` | Frontend API guide |
| `plano-frontend-api.md` | API integration plan and status, including job handling and API notes |

## API Errors

All API error responses use `{ "error": ..., "message": ... }`. The frontend displays an English title and explanation based on HTTP status (401, 404, 409, 413, 415, 422, 429, 503, 507, and 5xx), with the API `message` as additional detail. English messages returned by the API are preserved.

If an upload fails without a readable response (for example, a network failure or interrupted connection), the frontend sends a `/health` request and an authenticated request to distinguish an unavailable API, a rejected key, and a rejected upload.

## Tests

Run the DSS regression tests with Node.js 18 or later:

```bash
node --test tests/dss.test.cjs
```

The tests cover direct reports, legacy jobs, request timeouts, and completion and error states in both DSS panels. They do not contact the API.
