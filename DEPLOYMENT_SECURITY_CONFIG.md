# Deployment configuration for security fixes

## Optional backend limits

- `TENANT_MONTHLY_UPLOAD_QUOTA_BYTES`: maximum newly accepted upload bytes per tenant per UTC month. Defaults to `5368709120` (5 GiB). The quota covers knowledge documents, knowledge media, availability media, and product media. A reservation is rolled back if database persistence fails.
- `UPLOAD_MIN_FREE_DISK_BYTES`: free disk space the backend preserves after an upload. Defaults to `1073741824` (1 GiB). Uploads are rejected and their temporary files removed when the remaining space is below this value.
- The backend deployment must mount persistent storage at `/app/uploads-private` (the provided `docker-compose.yml` maps `./uploads-private`). This directory contains private knowledge documents and must survive container replacement.

The upload usage table starts at zero when migrated; existing files are not included in the first month's usage. The free disk reserve still protects the shared upload volume.

## GitHub Actions settings required for deployment

Set the repository secret `COOLIFY_WEBHOOK_URL` to the Coolify deployment webhook. If the backend has a separate Coolify service, set `COOLIFY_BACKEND_WEBHOOK_URL` too. Webhook URLs must remain in GitHub Secrets and must not be committed or printed in logs. Rotate any webhook UUID previously committed in the workflow history.

Optionally set the repository variable `PRODUCTION_HEALTHCHECK_URLS` to a comma-separated list of deployed health endpoints, for example:

```text
https://<backend-host>/health
```

Add another URL only when that deployed service exposes a real health endpoint that returns HTTP 2xx. When the variable is empty, deployment proceeds after Coolify accepts the webhook and the workflow warns that post-deployment health verification was skipped.

The deploy job fails when any configured Coolify webhook fails or a configured health endpoint does not return a successful HTTP response after retries. An empty health-check variable means the deployment is not verified for service health.

## Other rollout effects

- `CORS_ORIGIN` (or `FRONTEND_URL` when it is unset) must contain explicit origins; `*` is rejected because the API uses credentialed cookies. Localhost origins remain accepted outside production.
- Prisma migrations add inbound processing state, follow-up claim leases, and monthly upload usage. The deployment must apply the repository's Prisma migrations before serving traffic.
- On backend startup, legacy knowledge-document files referenced by `/uploads/...` are moved to `uploads-private/knowledge`, and API responses use tenant-authenticated file URLs. Public media files remain under `/uploads` for WhatsApp delivery.
- Follow-ups whose WAHA send outcome is ambiguous are marked `AMBIGUOUS` and excluded from automatic retry to prevent duplicate customer messages. Reconcile these rows before retrying them.
