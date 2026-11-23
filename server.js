const http = require("node:http");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const PORT = process.env.PORT || 8080;
const SANDBOX_SECRET = process.env.SANDBOX_SECRET || "";

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    return sendJson(res, 200, { ok: true });
  }

  if (req.method !== "POST" || req.url !== "/execute") {
    return sendJson(res, 404, { error: "Not found" });
  }

  if (SANDBOX_SECRET && req.headers["x-sandbox-secret"] !== SANDBOX_SECRET) {
    return sendJson(res, 401, { error: "Unauthorized" });
  }

  let body = "";
  for await (const chunk of req) body += chunk;

  let tmpDir = "";
  try {
    const { language, code, mode } = JSON.parse(body || "{}");
    if (!language || !code) {
      return sendJson(res, 400, { error: "language e code são obrigatórios." });
    }

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-"));

    if (language === "javascript") {
      const file = path.join(tmpDir, "index.js");
      fs.writeFileSync(file, code, "utf-8");
      const { stdout, stderr } = await execFileAsync("node", [file], { timeout: 5000 });
      return sendJson(res, 200, { stdout, stderr, code: 0 });
    }

    if (language === "java") {
      const match = code.match(/public\s+class\s+(\w+)/);
      const className = match?.[1] ?? "Main";
      const cleanCode = code.replace(/^(\s*)package\s+[\w.]+;/m, "$1// package");
      const file = path.join(tmpDir, `${className}.java`);
      fs.writeFileSync(file, cleanCode, "utf-8");

      if (mode === "debug") {
        await execFileAsync("javac", ["-g", file], { timeout: 8000 });
        const { stdout, stderr } = await execFileAsync(
          "java",
          ["-cp", "/app", "__FormacaoDebugDriver", className, tmpDir],
          { timeout: 10000, maxBuffer: 2 * 1024 * 1024 }
        );
        const markerIdx = stdout.indexOf("__DEBUG_JSON__");
        if (markerIdx !== -1) {
          const parsed = JSON.parse(stdout.slice(markerIdx + "__DEBUG_JSON__".length).trim());
          return sendJson(res, 200, parsed);
        }
        return sendJson(res, 200, { steps: [], stdout, stderr, code: 1 });
      }

      await execFileAsync("javac", [file], { timeout: 8000 });
      const { stdout, stderr } = await execFileAsync("java", ["-cp", tmpDir, className], {
        timeout: 5000,
      });
      return sendJson(res, 200, { stdout, stderr, code: 0 });
    }

    return sendJson(res, 400, { error: "Linguagem não suportada." });
  } catch (err) {
    return sendJson(res, 200, {
      stdout: err.stdout || "",
      stderr: err.stderr || err.message || "Erro na execução.",
      code: 1,
    });
  } finally {
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

server.listen(PORT, () => {
  console.log(`formacaoSandbox rodando na porta ${PORT}`);
});
