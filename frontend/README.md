# Planora frontend

The Next.js App Router client for the Planora NestJS backend. See the [frontend roadmap](../md/FRONTEND_ROADMAP.md) for the technology choices, folder structure, and frontend release phases.

## Local development

From the Planora root, run `npm run dev` to start both apps. Use `npm run dev:frontend` or `npm run dev:backend` to start one app. The combined command labels each app’s logs and stops both with Ctrl+C.

For a fresh checkout, install the dependencies in all three directories and generate the Prisma client after configuring `backend/.env`.

```powershell
npm ci
npm ci --prefix backend
npm ci --prefix frontend
npm --prefix backend run db:generate
npm run dev
```

Open [localhost:3000](http://localhost:3000). The frontend forwards requests to the backend at `http://localhost:3001` by default. The backend uses the PostgreSQL and Redis services configured in `backend/.env`. Copy `frontend/.env.example` to `frontend/.env.local` to configure a different `PLANORA_API_ORIGIN`.

The shared Axios client calls `/api/...` for data requests and `/auth/...` for authentication. Next.js rewrites those paths to NestJS, which keeps the existing `/auth` cookie paths usable through the frontend origin. Feature API functions use `apiRequest` from `src/lib/api/client.ts`.

## Verification

Run these commands from `frontend/`.

Vitest tests live in `test/` and mirror the structure of `src/`. Playwright browser tests live in `e2e/`.

```powershell
npm run lint
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

The browser tests start their own frontend server on port 3100 and a test API on port 3101 to verify request forwarding, cookie paths, and the login form. Their Next.js output uses `.next-e2e/` so the local development server can run at the same time. To use an installed Chrome browser, set `$env:PLAYWRIGHT_CHANNEL = "chrome"` before running the tests.

The `/login` form uses React Hook Form, Zod, and TanStack Query. After sign-in, the profile directs the user to email verification, username setup, or the calendar. The email verification and username setup routes currently show account status with recheck and sign-out actions. Their forms, registration, and calendar integration are upcoming.
