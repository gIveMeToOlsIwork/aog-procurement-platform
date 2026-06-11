# Deployment

The platform ships as one Next.js standalone server plus PostgreSQL. Local dev
stays zero-setup on SQLite; deployment flips the Prisma provider and runs the
same code against Postgres. The production build and the standalone server
entrypoint (`node apps/web/server.js` — the image's CMD) are verified end to
end; the Docker layers wrapping them follow that verified layout.

## The pieces

| File | Role |
| --- | --- |
| `Dockerfile` | Multi-stage build → slim runtime image (standalone server, no dev deps) |
| `docker-compose.yml` | Postgres 16 + one-shot schema push + web on :3000 |
| `scripts/set-db-provider.mjs` | Flips `prisma/schema.prisma` between sqlite/postgresql |
| `.env.example` | All supported env vars, documented |

## Quickstart (docker compose)

Set the Postgres password once in `.env` (compose reads it for interpolation —
an inline `VAR=x docker compose ...` prefix only works in bash, and worse, a
later command without it would silently fall back to the default password and
fail auth against the already-initialized volume):

```bash
echo POSTGRES_PASSWORD=change-me >> .env

docker compose up --build
# optional, DESTRUCTIVE (wipes + reloads demo data):
docker compose --profile seed up seed
```

Then http://localhost:3000 — log in with the seeded credentials
(`proc@hems.example` / `aog-demo`) if you ran the seed.

`migrate` runs `prisma db push --skip-generate` once per `up` and exits; the
web service waits for it. Postgres data persists in the `pgdata` volume.

## Deploying without Docker (Vercel / Railway / bare node)

1. Provision PostgreSQL; set `DATABASE_URL`.
2. `node scripts/set-db-provider.mjs postgresql`
3. `npx prisma generate && npx prisma db push`
4. `npm run build`, then either the platform's runner or
   `node apps/web/.next/standalone/apps/web/server.js`
   (copy `apps/web/.next/static` → `standalone/apps/web/.next/static` and
   `apps/web/public` → `standalone/apps/web/public` first; `PORT`/`HOSTNAME`
   env vars control binding).

## Why the provider flip exists

Prisma requires the datasource provider to be a literal in the schema — it
cannot come from an env var. The schema was written portable from day one
(String fields instead of enums, no SQLite-only types), so the flip is the
only change between dev and prod. Dev stays SQLite so a fresh clone runs with
zero infrastructure.

## Production checklist

- [ ] Set a real `POSTGRES_PASSWORD` / managed-Postgres `DATABASE_URL`.
- [ ] Do **not** run the seed against production data (it wipes all tables;
      seed.mjs additionally refuses Postgres URLs unless `SEED_CONFIRM=yes`).
- [ ] Change the seeded demo password or delete the demo users after first
      login. The compose `db` publishes no host port (by design), so use
      `docker compose exec db psql -U aog aog` for SQL access.
- [ ] Put TLS in front (the session cookie is `Secure` only behind HTTPS).
- [ ] Configure `ERPNEXT_*` only when the ERP mirror should go live — unset
      means fully gated, no outbound calls.
