// Minimal server-side client for Snowflake's SQL API (REST), authenticated
// via a Programmatic Access Token. Never import this from client components.

type Binding = { type: string; value: string };

type StatementResponse = {
  resultSetMetaData: {
    rowType: { name: string }[];
    partitionInfo?: { rowCount: number }[];
  };
  data: string[][];
  statementHandle: string;
  message?: string;
};

function baseUrl() {
  const account = process.env.SNOWFLAKE_ACCOUNT;
  if (!account) throw new Error("Missing SNOWFLAKE_ACCOUNT env var");
  return `https://${account}.snowflakecomputing.com`;
}

function headers() {
  const token = process.env.SNOWFLAKE_TOKEN;
  if (!token) throw new Error("Missing SNOWFLAKE_TOKEN env var");
  return {
    Authorization: `Bearer ${token}`,
    "X-Snowflake-Authorization-Token-Type": "PROGRAMMATIC_ACCESS_TOKEN",
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

export async function runQuery(
  sql: string,
  bindings?: Record<string, Binding>,
  timeout = 60
): Promise<{ columns: string[]; rows: string[][] }> {
  const url = `${baseUrl()}/api/v2/statements`;
  let res = await fetch(url, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ statement: sql, timeout, ...(bindings ? { bindings } : {}) }),
    cache: "no-store",
  });
  let data = (await res.json()) as StatementResponse;

  while (res.status === 202) {
    await new Promise((r) => setTimeout(r, 1000));
    res = await fetch(`${baseUrl()}/api/v2/statements/${data.statementHandle}`, {
      headers: headers(),
      cache: "no-store",
    });
    data = (await res.json()) as StatementResponse;
  }

  if (res.status !== 200) {
    throw new Error(`Snowflake query failed (${res.status}): ${data.message ?? JSON.stringify(data)}`);
  }

  const columns = data.resultSetMetaData.rowType.map((c) => c.name);
  const rows = [...data.data];

  const partitions = data.resultSetMetaData.partitionInfo ?? [];
  if (partitions.length > 1) {
    for (let i = 1; i < partitions.length; i++) {
      const r = await fetch(
        `${baseUrl()}/api/v2/statements/${data.statementHandle}?partition=${i}`,
        { headers: headers(), cache: "no-store" }
      );
      const part = (await r.json()) as StatementResponse;
      rows.push(...part.data);
    }
  }

  return { columns, rows };
}
