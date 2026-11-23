# Formação Sandbox (Cloud Run)

Microserviço leve em **Docker (JDK 25 + Node.js)** para executar código Java e JavaScript com segurança no **Google Cloud Run**.

## 🚀 Deploy no Google Cloud Run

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

## 🔗 Conectar com o `formacaoPlataforma` (Vercel)

No painel da Vercel (ou `.env.local`), adicione:
- `SANDBOX_API_URL=https://sua-url-do-cloud-run.run.app/execute`
- `SANDBOX_SECRET=uma-senha-forte-aqui`
