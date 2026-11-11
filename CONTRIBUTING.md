# Contributing

## Local setup

1. Install Node.js 22, pnpm 9, and Docker Desktop.
2. Clone the repository and run `pnpm install`.
3. Run `pnpm configure` and select `local`.
4. Start the development stack:

   ```text
   docker compose -f docker-compose.dev.yml up
   ```

5. Open <http://localhost:3000>. The foundation page should show `Foundation stack ready`.

`pnpm configure` preserves existing `.env.local` values and writes only the
variables represented in `.env.example`. Provider credentials are never printed.

## Quality checks

Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm format:check` before
opening a pull request.
