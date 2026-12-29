# Monitoring

`GET /metrics` gives counters in the Prometheus format. These files use them:

- `prometheus.example.yml`: how to read them. Set `METRICS_TOKEN` on each server and read each server directly.
- `alerts.yml`: eight alerts, for the targets in [docs/OPERATIONS.md](../../docs/OPERATIONS.md). `alerts.test.yml` tests them: `promtool test rules alerts.test.yml`.
- `grafana-dashboard.json`: import it under **Dashboards → New → Import**.

Without Prometheus, `deploy/healthcheck.sh` watches the most important of these every minute on the VM.
