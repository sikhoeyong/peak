# Peak Management Dashboard

Daily trends for COS skilled calls — **Chinese**, **Client**, and **Chinese
Assistant** — over a filterable date range. Built with Next.js and
shadcn/ui.

## Data source

Queries `PROD_WONDERS_LAKE.CALL_CENTER.CALLS` in Snowflake via the Snowflake
SQL API (`lib/snowflake.ts`), called server-side only from the
`/api/trends` route (`app/api/trends/route.ts`, logic in `lib/trends.ts`).
The Snowflake credentials never reach the browser.

A call counts toward a skill if that skill flag appears anywhere in its
`CALL_SKILLS_REQUIRED` list — a call tagged with more than one of the three
skills counts toward each. Day boundaries use `HOOP_DATE` (the call
center's business-day field), not calendar midnight.

## Metrics

- **Call Volume** — total calls per day per skill.
- **Abandonment Rate** — `abandoned / total` calls.
- **SLA %** — % of finished calls answered within 30 seconds of wait time
  (`CALL_WAIT_IN_SECONDS <= 30`). Adjust `SLA_THRESHOLD_SECONDS` in
  `lib/trends.ts` if your internal SLA target differs.
- **Avg Handle Time** — average `CALL_DURATION_IN_SECONDS + WRAP_UP_TIME_IN_SECONDS`
  for finished calls (talk time + after-call wrap-up). Adjust in
  `lib/trends.ts` if your org defines handle time differently.

## Setup

```bash
npm install
```

Credentials live in `.env` (git-ignored): `SNOWFLAKE_ACCOUNT` and
`SNOWFLAKE_TOKEN` (a Snowflake Programmatic Access Token).

## Run

```bash
npm run dev -- -p 8501
```

Opens at http://localhost:8501. Use the sidebar to pick a date range,
filter skills, and switch the trend metric.

For a production build: `npm run build && npm run start -- -p 8501`.
