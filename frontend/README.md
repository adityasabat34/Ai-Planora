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

The browser tests start their own frontend server on port 3100 and a test API on port 3101 to verify request forwarding, cookie paths, authentication, and dashboard access. Their Next.js output uses `.next-e2e/` so the local development server can run at the same time. To use an installed Chrome browser, set `$env:PLAYWRIGHT_CHANNEL = "chrome"` before running the tests.

The `/login`, `/register`, and `/setup-username` forms use React Hook Form, Zod, and TanStack Query. Registration requests a code by email and submits it with the account details. The returned profile directs the user to email verification, username setup, or the calendar. Username setup checks availability after a 350 ms pause and saves the username before opening the calendar. The email verification route for existing accounts currently shows account status with recheck and sign-out actions.

The dashboard and setup screens use `useAccountAccess` to check `GET /users/me` on mount. A signed-out visitor goes to `/login`. A signed-in visitor must verify their email and finish username setup before seeing the dashboard. Temporary profile errors offer a retry. NestJS enforces access to the underlying data.

Sign out from the desktop sidebar or the mobile navigation menu. A successful `POST /auth/logout` clears the cached session and returns the user to login. A failed request keeps the dashboard open so the user can retry.
