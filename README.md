# ChainLearn API

Stellar-based learning platform backend built with Fastify, TypeScript, and Drizzle ORM.

## Overview

ChainLearn is a decentralized learning platform that enables users to:
- Authenticate using their Stellar wallet (SEP-10)
- Enroll in courses and complete quizzes
- Earn token rewards for passing quizzes (on-chain via Soroban)
- Receive NFT credentials for course completion

## Tech Stacks

| Layer | Technology |
|-------|------------|
| Framework | Fastify 5 |
| Language | TypeScript (strict mode) |
| Database | PostgreSQL 16 + Drizzle ORM |
| Cache | Redis 7 (ioredis) |
| Blockchain | Stellar SDK + Soroban RPC |
| Auth | SEP-10 wallet auth + JWT |
| Validation | Zod |
| Logging | Pino |
| Testing | Vitest |

## Quick Start

### Prerequisites

- Node.js >= 22
- Docker & Docker Compose
- A Stellar testnet account (for the platform wallet)

### Setup

```bash
# Clone and install
cd chainlearn-api
npm install

# Configure environment
cp .env.example .env
# Edit .env with your Stellar keys and database URL

# Start database and cache
docker compose up -d

# Run migrations
npm run db:generate
npm run db:migrate

# Seed sample data (creates Alice as an admin user and Bob as a regular learner)
npm run db:seed

# Start development server
npm run dev
```

The API will be available at `http://localhost:3000`.

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `NODE_ENV` | Environment mode (`development`, `production`, `test`) | `development` |
| `PORT` | Server port | `3000` |
| `HOST` | Bind address | `0.0.0.0` |
| `DATABASE_URL` | PostgreSQL connection string | *required* |
| `REDIS_URL` | Redis connection string | `redis://localhost:6379` |
| `CORS_ORIGINS` | Comma-separated allow-list of browser origins | *env default* |
| `JWT_SECRET` | JWT signing secret (64+ chars / 256-bit, non-placeholder) | *required* |
| `JWT_SECRET_PREVIOUS` | Comma-separated previous JWT secrets for key rotation | *optional* |
| `STELLAR_NETWORK` | `testnet` or `mainnet` | `testnet` |
| `STELLAR_HORIZON_URL` | Horizon server URL | *required* |
| `STELLAR_SOROBAN_RPC_URL` | Soroban RPC URL | *required* |
| `STELLAR_PLATFORM_SECRET` | Platform wallet secret key (`S...`) | *required* |
| `STELLAR_QUIZ_CONTRACT_ID` | Quiz Soroban contract address | *required* |
| `STELLAR_REWARD_CONTRACT_ID` | Reward Soroban contract address | *required* |
| `STELLAR_CREDENTIAL_CONTRACT_ID` | Credential Soroban contract address | *required* |
| `STELLAR_PROGRESS_TRACKER_CONTRACT_ID` | Optional on-chain `contentHash` verification contract | *optional* |
| `RATE_LIMIT_MAX` | Max requests per window | `100` |
| `RATE_LIMIT_WINDOW_MS` | Rate limit window (ms) | `60000` |
| `MAX_ENROLLMENTS` | Max active (uncompleted) enrollments per user | `10` |
| `REQUEST_TIMEOUT_MS` | Global HTTP request timeout (ms) | `30000` |
| `QUIZ_GENERATION_TIMEOUT_MS` | Timeout for AI quiz generation requests (ms) | `60000` |
| `REQUEST_BODY_LIMIT_BYTES` | Max JSON request body size (bytes) | `1048576` |
| `MULTIPART_BODY_LIMIT_BYTES` | Max multipart upload size (bytes) | `5242880` |
| `AVATAR_UPLOAD_MAX_BYTES` | Max user avatar file size (bytes) | `2097152` |
| `AVATAR_UPLOAD_DIR` | Directory for uploaded user avatars | `uploads/avatars` |
| `PUBLIC_BASE_URL` | Public base URL used in download/avatar links | *optional* |
| `AI_SERVICE_URL` | Base URL for `chainlearn-ai` service | `http://localhost:8000` |
| `AI_TIMEOUT_MS` | AI service request timeout (ms) | `30000` |

## API Endpoints

All versioned API endpoints are served under the `/api/v1` prefix. Interactive OpenAPI (Swagger) documentation is available at `/docs`.

### Authentication

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/v1/auth/challenge` | Generate SEP-10 challenge |
| `POST` | `/api/v1/auth/verify` | Verify signed challenge, get JWT & refresh token |
| `POST` | `/api/v1/auth/refresh` | Rotate refresh token and issue new access token |
| `POST` | `/api/v1/auth/logout` | Revoke current JWT and optional refresh family |
| `GET` | `/api/v1/auth/sessions` | List active sessions |

### Users

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/v1/users/me` | Get authenticated user profile |
| `PUT` | `/api/v1/users/me` | Update user profile |
| `GET` | `/api/v1/users/me/progress` | Get learning progress stats |
| `GET` | `/api/v1/users/me/certificates` | List earned certificates |
| `GET` | `/api/v1/users/me/badges` | List earned and available badges |
| `GET` | `/api/v1/users/me/notifications` | List user notifications |

### Courses

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/v1/courses` | List available courses |
| `GET` | `/api/v1/courses/:id` | Get course details |
| `GET` | `/api/v1/courses/:id/syllabus` | Get course syllabus |
| `POST` | `/api/v1/courses/:id/enroll` | Enroll in a course (supports `?ref=`) |
| `POST` | `/api/v1/courses/:id/waitlist` | Join a course waitlist |
| `DELETE` | `/api/v1/courses/:id/waitlist` | Leave a course waitlist |
| `GET` | `/api/v1/courses/share/:code` | Resolve a course share/referral link |

### Quizzes

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/v1/quizzes/generate` | Generate a quiz for a module |
| `POST` | `/api/v1/quizzes/:id/submit` | Submit quiz answers |
| `POST` | `/api/v1/quizzes/:id/feedback` | Submit question feedback |
| `GET` | `/api/v1/quizzes/:id/feedback/summary` | Get per-question feedback summary (admin) |

### Rewards

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/v1/rewards/claim` | Claim reward for passed quiz |
| `GET` | `/api/v1/rewards/history` | Get reward claim history |
| `GET` | `/api/v1/rewards/leaderboard` | Get rewards leaderboard |

### Credentials

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/v1/credentials/mint` | Mint course completion NFT |
| `GET` | `/api/v1/credentials` | List user credentials |
| `GET` | `/api/v1/credentials/:id/certificate` | Download credential certificate |

### Announcements & Admin

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/v1/announcements` | List published announcements |
| `GET` | `/api/v1/admin/dashboard` | Admin platform dashboard stats |
| `GET` | `/api/v1/admin/users` | Search and list users |
| `GET` | `/api/v1/admin/audit-logs` | Paginated audit log listing |
| `GET` | `/api/v1/admin/courses` | Admin course management |
| `GET` | `/api/v1/admin/badges` | Admin badge definitions |
| `GET` | `/api/v1/admin/webhooks` | Admin webhook management |
| `GET` | `/api/v1/admin/announcements` | Admin announcement management |

### Health

The API exposes three health check endpoints with distinct responsibilities:

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/health/live` | **Liveness** — always returns `200 { status: "ok" }`. Wire to Kubernetes `livenessProbe` or any "is the process alive?" check. A failing liveness probe triggers a container restart. |
| `GET` | `/health/ready` | **Readiness** — returns `200` when PostgreSQL and Redis are reachable, `503` otherwise. Wire to Kubernetes `readinessProbe` and load balancer health gates. Stellar is deliberately excluded: a blockchain outage must not remove healthy API instances from rotation, since course browsing, quiz taking, and other non-Stellar features continue to work. |
| `GET` | `/health` | **Full health** — checks all four dependencies (DB, Redis, Stellar Horizon, Soroban RPC). Returns `200 healthy` or `503 degraded`. Intended for monitoring dashboards and alerting only — **do not** wire this to probes that restart containers or pull instances from the load balancer. |

**Example readiness response (healthy):**
```json
{
  "status": "ready",
  "checks": {
    "database": "ok",
    "redis": "ok"
  }
}
```

**Example full health response (Soroban degraded):**
```json
{
  "status": "degraded",
  "timestamp": "2026-09-30T12:00:00.000Z",
  "uptime": 3600,
  "checks": {
    "database": "ok",
    "redis": "ok",
    "stellar_horizon": "ok",
    "stellar_soroban": "error"
  }
}
```

## Database Schema

### Tables

- **users** — Stellar wallet-linked user profiles with learning preferences
- **courses** — Course catalog with content references
- **enrollments** — User-course enrollment tracking
- **quizzes** — Generated quizzes with JSONB question arrays
- **quiz_submissions** — Graded answers with reward tracking
- **credentials** — NFT certificate records

### Migrations

```bash
# Generate migration from schema changes
npm run db:generate

# Apply pending migrations
npm run db:migrate

# Open Drizzle Studio (visual DB browser)
npm run db:studio
```

## Project Structure

```
src/
├── server.ts              # Fastify bootstrap + route registration
├── config/                # Environment + service configs
├── modules/               # Feature modules (auth, users, courses, etc.)
│   └── [module]/
│       ├── *.controller.ts  # Request handlers
│       ├── *.service.ts     # Business logic
│       ├── *.routes.ts      # Route definitions
│       └── *.types.ts       # Zod schemas + TypeScript types
├── stellar/               # Stellar SDK wrappers
├── middleware/             # Auth, validation, rate limiting, error handling
├── database/              # Schema, migrations, seed data
└── utils/                 # Logger, crypto, error classes
```

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Start dev server with hot reload |
| `npm run build` | Compile TypeScript |
| `npm start` | Run compiled production build |
| `npm test` | Run test suite |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | Type-check without emitting |

## Docker

```bash
# Build production image
docker build -t chainlearn-api .

# Run with environment
docker run -p 3000:3000 --env-file .env chainlearn-api
```

## Testing

```bash
# Run all tests
npm test

# Watch mode
npm run test:watch

# Run end-to-end tests via Docker Compose
docker compose --profile test run --rm app-test
```

Tests are located in `tests/` with unit tests under `unit/` and end-to-end API tests under `e2e/`.

## License

[MIT](LICENSE)
