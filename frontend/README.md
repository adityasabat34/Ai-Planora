# Planora frontend

The Next.js App Router client for the Planora NestJS backend. See the [frontend roadmap](../md/FRONTEND_ROADMAP.md) for the technology choices, folder structure, and frontend release phases.

## Local development

```powershell
npm ci
npm run dev
```

Open [localhost:3000](http://localhost:3000). The frontend forwards requests to the backend at `http://localhost:3001` by default. Copy `.env.example` to `.env.local` to configure a different `PLANORA_API_ORIGIN`.

The shared Axios client calls `/api/...` for data requests and `/auth/...` for authentication. Next.js rewrites those paths to NestJS, which keeps the existing `/auth` cookie paths usable through the frontend origin. Feature API functions use `apiRequest` from `src/lib/api/client.ts`.

## Verification

Vitest tests live in `test/` and mirror the structure of `src/`. Playwright browser tests live in `e2e/`.

```powershell
npm run lint
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

The browser tests start their own frontend server on port 3100 and a test API on port 3101 to verify request forwarding and cookie paths. Their Next.js output uses `.next-e2e/` so the local development server can run at the same time. To use an installed Chrome browser, set `$env:PLAYWRIGHT_CHANNEL = "chrome"` before running the tests. The landing page and initial layouts are available now. The sign-in, registration, and calendar routes will be connected to the backend during their respective implementation phases.
