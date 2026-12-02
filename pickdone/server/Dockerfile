FROM node:22-alpine

WORKDIR /app

COPY sync-relay.mjs sync-relay-sqlite.mjs sync-relay-entitlement.mjs ./
COPY billing/entitlements.mjs billing/plans.mjs ./billing/

RUN mkdir -p /data && chown -R node:node /app /data

USER node

ENV PORT=58480 \
    HOST=0.0.0.0

VOLUME ["/data"]
EXPOSE 58480

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 58480) + '/v1/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "sync-relay.mjs", "--store", "file", "--data", "/data"]
