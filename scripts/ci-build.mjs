// Build with an empty, loopback-only read API. Never require production
// Supabase credentials or real user records for a CI build.
import { createServer } from "node:http";
import { spawn } from "node:child_process";

const server = createServer((request, response) => {
  const read = request.method === "GET" || request.method === "HEAD";
  response.writeHead(read ? 200 : 405, { "content-type": "application/json" });
  response.end(read ? "[]" : JSON.stringify({ message: "Read-only build fixture" }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
try {
  const port = server.address().port;
  const result = await new Promise((resolve, reject) => {
    const child = spawn("npm", ["run", "build"], {
      stdio: "inherit",
      env: {
        ...process.env,
        NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${port}`,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "ci-build-anon-fixture",
        SUPABASE_SERVICE_ROLE_KEY: "ci-build-service-fixture",
        OPENAI_API_KEY: "ci-build-embedding-fixture",
        OPENAI_BASE_URL: `http://127.0.0.1:${port}/v1`,
        LLM_BASE_URL: `http://127.0.0.1:${port}/v1`,
        LLM_API_KEY: "ci-build-llm-fixture",
        NEXT_PUBLIC_SITE_URL: "https://example.invalid",
        NEXT_TELEMETRY_DISABLED: "1",
      },
    });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
  process.exitCode = result;
} finally {
  server.close();
  server.closeAllConnections();
}
