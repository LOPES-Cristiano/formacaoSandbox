const http = require("node:http");
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const PORT = process.env.PORT || 8080;
const SANDBOX_SECRET = process.env.SANDBOX_SECRET || "";

const MAX_BODY_BYTES = 128 * 1024; // 128 KB
const MAX_FILES = 20;
const MAX_OUTPUT_BYTES = 64 * 1024; // 64 KB
const MAX_DEBUG_OUTPUT_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_CONCURRENT_EXECUTIONS = 8;

let activeExecutions = 0;

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
}

function isAuthorized(req) {
  if (!SANDBOX_SECRET) return true;
  const header = String(req.headers["x-sandbox-secret"] || "");
  const expected = Buffer.from(SANDBOX_SECRET, "utf-8");
  const actual = Buffer.from(header, "utf-8");
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

/**
 * Monta um ambiente mínimo e isolado para os processos dos alunos.
 * Nunca propaga SANDBOX_SECRET, credenciais de nuvem ou variáveis sensíveis do host.
 */
function buildSafeEnv(tmpDir) {
  return {
    PATH: process.env.PATH || "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    HOME: tmpDir,
    TMPDIR: tmpDir,
    TEMP: tmpDir,
    TMP: tmpDir,
    NODE_ENV: "sandbox",
  };
}

function sanitizeRelativePath(rawPath) {
  const normalized = String(rawPath || "").replace(/\\/g, "/").replace(/^\/+/, "").trim();
  if (!normalized || normalized.includes("..") || path.isAbsolute(normalized)) {
    return null;
  }
  const parts = normalized.split("/").filter((p) => p && p !== ".");
  if (parts.length === 0 || parts.some((p) => p === "..")) {
    return null;
  }
  return parts.join("/");
}

function collectJavaFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectJavaFiles(full));
    } else if (entry.name.endsWith(".java")) {
      results.push(full);
    }
  }
  return results;
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        const err = new Error("Payload excede o limite permitido.");
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    return sendJson(res, 200, { ok: true, activeExecutions });
  }

  if (req.method !== "POST" || req.url !== "/execute") {
    return sendJson(res, 404, { error: "Not found" });
  }

  if (!isAuthorized(req)) {
    return sendJson(res, 401, { error: "Unauthorized" });
  }

  if (activeExecutions >= MAX_CONCURRENT_EXECUTIONS) {
    return sendJson(
      res,
      429,
      { error: "Sandbox ocupado no momento. Tente novamente em alguns segundos." },
      { "Retry-After": "3" }
    );
  }

  activeExecutions += 1;
  let tmpDir = "";
  try {
    const body = await readRequestBody(req, MAX_BODY_BYTES);
    const { language, code, mode, files, entryFile } = JSON.parse(body || "{}");
    if (!language || (!code && (!Array.isArray(files) || files.length === 0))) {
      return sendJson(res, 400, { error: "language e code são obrigatórios." });
    }

    if (Array.isArray(files) && files.length > MAX_FILES) {
      return sendJson(res, 400, {
        error: `Limite máximo de ${MAX_FILES} arquivos por execução excedido.`,
      });
    }

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-"));
    const safeEnv = buildSafeEnv(tmpDir);
    const inputFiles =
      Array.isArray(files) && files.length > 0
        ? files
        : [{ path: language === "java" ? "Main.java" : "index.js", content: String(code || "") }];

    if (language === "javascript") {
      let resolvedEntry = "index.js";
      const sanitizedEntry = entryFile ? sanitizeRelativePath(entryFile) : null;

      for (const f of inputFiles) {
        const rel = sanitizeRelativePath(f.path);
        if (!rel) continue;
        const target = path.join(tmpDir, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, String(f.content ?? ""), "utf-8");
        if (sanitizedEntry && rel === sanitizedEntry) {
          resolvedEntry = rel;
        }
      }

      const entryPath = path.join(tmpDir, resolvedEntry);
      if (!fs.existsSync(entryPath)) {
        fs.writeFileSync(entryPath, String(code || ""), "utf-8");
      }

      const { stdout, stderr } = await execFileAsync(
        "node",
        ["--max-old-space-size=96", entryPath],
        {
          cwd: tmpDir,
          env: safeEnv,
          timeout: 5000,
          maxBuffer: MAX_OUTPUT_BYTES,
          killSignal: "SIGKILL",
        }
      );
      return sendJson(res, 200, { stdout, stderr, code: 0 });
    }

    if (language === "java") {
      const outDir = path.join(tmpDir, "__out");
      fs.mkdirSync(outDir, { recursive: true });

      const sanitizedEntry = entryFile ? sanitizeRelativePath(entryFile) : null;
      let mainClassName = "Main";
      let mainFileFound = false;

      for (const f of inputFiles) {
        const rel = sanitizeRelativePath(f.path);
        if (!rel || !rel.endsWith(".java")) continue;

        const content = String(f.content ?? "");
        const isRootFile = !rel.includes("/");
        const isEntry = sanitizedEntry ? rel === sanitizedEntry : !mainFileFound;
        const processedContent = isRootFile
          ? content.replace(/^(\s*)package\s+[\w.]+;/m, "$1// package")
          : content;

        let targetRel = rel;
        if (isEntry) {
          mainFileFound = true;
          const classMatch = processedContent.match(/public\s+class\s+(\w+)/);
          const rawClass = classMatch?.[1] || path.basename(rel, ".java");
          const pkgMatch = !isRootFile ? processedContent.match(/^\s*package\s+([\w.]+)\s*;/m) : null;
          mainClassName = pkgMatch ? `${pkgMatch[1]}.${rawClass}` : rawClass;
          if (isRootFile && classMatch?.[1]) {
            targetRel = `${classMatch[1]}.java`;
          }
        }

        const target = path.join(tmpDir, targetRel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, processedContent, "utf-8");
      }

      const javaFiles = collectJavaFiles(tmpDir);
      if (javaFiles.length === 0) {
        const rawCode = String(code || "");
        const match = rawCode.match(/public\s+class\s+(\w+)/);
        mainClassName = match?.[1] || "Main";
        const cleanCode = rawCode.replace(/^(\s*)package\s+[\w.]+;/m, "$1// package");
        const file = path.join(tmpDir, `${mainClassName}.java`);
        fs.writeFileSync(file, cleanCode, "utf-8");
        javaFiles.push(file);
      }

      if (mode === "debug") {
        await execFileAsync("javac", ["-J-Xmx192m", "-g", "-d", outDir, ...javaFiles], {
          cwd: tmpDir,
          env: safeEnv,
          timeout: 10000,
          maxBuffer: MAX_OUTPUT_BYTES,
          killSignal: "SIGKILL",
        });
        const { stdout, stderr } = await execFileAsync(
          "java",
          [
            "-Xmx128m",
            "-XX:ActiveProcessorCount=1",
            `-Djava.io.tmpdir=${tmpDir}`,
            "-cp",
            "/app",
            "__FormacaoDebugDriver",
            mainClassName,
            outDir,
          ],
          {
            cwd: tmpDir,
            env: safeEnv,
            timeout: 10000,
            maxBuffer: MAX_DEBUG_OUTPUT_BYTES,
            killSignal: "SIGKILL",
          }
        );
        const markerIdx = stdout.indexOf("__DEBUG_JSON__");
        if (markerIdx !== -1) {
          const parsed = JSON.parse(stdout.slice(markerIdx + "__DEBUG_JSON__".length).trim());
          return sendJson(res, 200, parsed);
        }
        return sendJson(res, 200, { steps: [], stdout, stderr, code: 1 });
      }

      await execFileAsync("javac", ["-J-Xmx192m", "-d", outDir, ...javaFiles], {
        cwd: tmpDir,
        env: safeEnv,
        timeout: 10000,
        maxBuffer: MAX_OUTPUT_BYTES,
        killSignal: "SIGKILL",
      });
      const { stdout, stderr } = await execFileAsync(
        "java",
        [
          "-Xmx128m",
          "-XX:ActiveProcessorCount=1",
          `-Djava.io.tmpdir=${tmpDir}`,
          "-cp",
          outDir,
          mainClassName,
        ],
        {
          cwd: tmpDir,
          env: safeEnv,
          timeout: 5000,
          maxBuffer: MAX_OUTPUT_BYTES,
          killSignal: "SIGKILL",
        }
      );
      return sendJson(res, 200, { stdout, stderr, code: 0 });
    }

    return sendJson(res, 400, { error: "Linguagem não suportada." });
  } catch (err) {
    if (err && err.statusCode === 413) {
      return sendJson(res, 413, { error: err.message });
    }
    const isMaxBuffer =
      typeof err?.message === "string" && err.message.includes("maxBuffer");
    const isTimedOut = Boolean(err?.killed && err?.signal === "SIGKILL");
    const friendlyStderr = isMaxBuffer
      ? "Saída do programa excedeu o limite máximo permitido (64 KB). Verifique se há loops imprimindo demais."
      : isTimedOut
      ? "Tempo limite de execução excedido. Verifique se há loops infinitos no código."
      : err?.stderr || err?.message || "Erro na execução.";

    return sendJson(res, 200, {
      stdout: err?.stdout || "",
      stderr: friendlyStderr,
      code: 1,
    });
  } finally {
    activeExecutions = Math.max(0, activeExecutions - 1);
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

server.listen(PORT, () => {
  console.log(`formacaoSandbox rodando na porta ${PORT}`);
});
