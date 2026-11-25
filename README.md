# Formação Sandbox (Cloud Run)

Microserviço leve e isolado em **Docker (JDK 25 Alpine + Node.js)** para compilar, executar e depurar passo-a-passo código **Java 25** (via JDI) e **JavaScript (Node.js)** com segurança no **Google Cloud Run**.

## Segurança e Limites Integrados

- **Container não-root**: executa com usuário dedicado `sandbox` (`USER sandbox`), mantendo `/app` somente leitura (`root:root`).
- **Autenticação**: valida o header `x-sandbox-secret` via `crypto.timingSafeEqual` quando `SANDBOX_SECRET` está definido.
- **Ambiente sanitizado (`buildSafeEnv`)**: processos dos alunos nunca recebem `SANDBOX_SECRET` nem variáveis sensíveis do host.
- **Limites de proteção**:
  - Body máximo: **128 KB** (`413 Payload Too Large`)
  - Máximo de **20 arquivos** virtuais por execução (`400`) com proteção anti Path Traversal
  - Máximo de **8 execuções simultâneas** (`429 Too Many Requests` + `Retry-After`)
  - Memória e CPU: Node.js `--max-old-space-size=96`, `javac -J-Xmx192m`, `java -Xmx128m -XX:ActiveProcessorCount=1`
  - Saída máxima: **64 KB** (modo `run`) / **2 MB** (modo `debug`)
  - Timeouts com `SIGKILL`: **5s** (execução) / **10s** (compilação e debug JDI)

## Endpoints

- `GET /health` → `200 OK` `{ "ok": true, "activeExecutions": 0 }`
- `POST /execute` → Header `x-sandbox-secret`. Aceita `{ language: "java" | "javascript", code?, files?, entryFile?, mode?: "run" | "debug" }`.

## Execução Local (Docker)

```bash
cd formacaoSandbox
docker build -t formacao-sandbox .
docker run -p 8080:8080 -e SANDBOX_SECRET=minha-senha-local formacao-sandbox
curl http://localhost:8080/health
```

## Deploy no Google Cloud Run

Na pasta `formacaoSandbox/`, execute:

```bash
gcloud run deploy formacao-sandbox \
  --source . \
  --region southamerica-east1 \
  --allow-unauthenticated \
  --max-instances=2 \
  --memory=512Mi \
  --set-env-vars="SANDBOX_SECRET=uma-senha-forte-aqui"
```

## Conectar com o `formacaoPlataforma` (Vercel)

No painel da Vercel (ou `.env.local`), adicione:
- `SANDBOX_API_URL=https://sua-url-do-cloud-run.run.app/execute`
- `SANDBOX_SECRET=uma-senha-forte-aqui`
