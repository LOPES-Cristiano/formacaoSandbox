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
    const { language, code, mode, files, entryFile } = JSON.parse(body || "{}");
    if (!language || (!code && (!Array.isArray(files) || files.length === 0))) {
      return sendJson(res, 400, { error: "language e code são obrigatórios." });
    }

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-"));
    const inputFiles =
      Array.isArray(files) && files.length > 0
        ? files
        : [{ path: language === "java" ? "Main.java" : "index.js", content: code }];

    if (language === "javascript") {
      let resolvedEntry = "index.js";
      const sanitizedEntry = entryFile ? sanitizeRelativePath(entryFile) : null;

      for (const f of inputFiles) {
        const rel = sanitizeRelativePath(f.path);
        if (!rel) continue;
        const target = path.join(tmpDir, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, f.content, "utf-8");
        if (sanitizedEntry && rel === sanitizedEntry) {
          resolvedEntry = rel;
        }
      }

      const entryPath = path.join(tmpDir, resolvedEntry);
      if (!fs.existsSync(entryPath)) {
        fs.writeFileSync(entryPath, code || "", "utf-8");
      }

      const { stdout, stderr } = await execFileAsync("node", [entryPath], {
        cwd: tmpDir,
        timeout: 5000,
      });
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

        const isRootFile = !rel.includes("/");
        const isEntry = sanitizedEntry ? rel === sanitizedEntry : !mainFileFound;
        const processedContent = isRootFile
          ? f.content.replace(/^(\s*)package\s+[\w.]+;/m, "$1// package")
          : f.content;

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
        const match = code.match(/public\s+class\s+(\w+)/);
        mainClassName = match?.[1] || "Main";
        const cleanCode = code.replace(/^(\s*)package\s+[\w.]+;/m, "$1// package");
        const file = path.join(tmpDir, `${mainClassName}.java`);
        fs.writeFileSync(file, cleanCode, "utf-8");
        javaFiles.push(file);
      }

      if (mode === "debug") {
        await execFileAsync("javac", ["-g", "-d", outDir, ...javaFiles], { timeout: 10000 });
        const { stdout, stderr } = await execFileAsync(
          "java",
          ["-cp", "/app", "__FormacaoDebugDriver", mainClassName, outDir],
          { timeout: 10000, maxBuffer: 2 * 1024 * 1024 }
        );
        const markerIdx = stdout.indexOf("__DEBUG_JSON__");
        if (markerIdx !== -1) {
          const parsed = JSON.parse(stdout.slice(markerIdx + "__DEBUG_JSON__".length).trim());
          return sendJson(res, 200, parsed);
        }
        return sendJson(res, 200, { steps: [], stdout, stderr, code: 1 });
      }

      await execFileAsync("javac", ["-d", outDir, ...javaFiles], { timeout: 10000 });
      const { stdout, stderr } = await execFileAsync("java", ["-cp", outDir, mainClassName], {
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
