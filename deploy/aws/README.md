# SystemCraft on AWS

Terraform for a setup that survives the loss of a zone: two or more servers on ECS Fargate in two zones, behind an HTTPS load balancer with a firewall, and a Postgres database with a standby.

**State of this code:** `terraform validate`, an offline plan (63 resources) and a security scan pass, and the container was run with the same command, settings and TLS checks against a Postgres. **It has never been applied to a real AWS account.** Try it in a test account first.

## What it costs

About **$250 a month** in us-east-1 for a small pilot, before AI: servers $72, database with standby $106, NAT gateway $33, load balancer $17, firewall $9, and the rest for logs, metrics, secrets and traffic. The figures come from importing this plan into SystemCraft (`systemcraft import terraform`), plus the NAT gateway. A staging copy with `database_standby = false` and `servers = { min = 1, max = 1 }` costs about $155.

## Before you start

1. A domain, and an ACM certificate for it in the same region.
2. An application at your identity provider (OpenID Connect), with the return address `https://YOUR-DOMAIN/auth/callback`. Require multi-factor sign-in there.
3. An S3 bucket for Terraform's state. Uncomment `backend "s3"` in `versions.tf`.
4. Terraform 1.11 or newer.

## First time

```bash
cp example.tfvars production.tfvars        # and fill it in; Git ignores it
terraform init

# 1. the image store and the place for the sign-in secret
terraform apply -var-file=production.tfvars -target=aws_ecr_repository.main -target=aws_secretsmanager_secret.oidc

# 2. your image, under an exact tag (from the top folder of the repository)
TAG=$(git rev-parse --short HEAD); REPO=$(terraform -chdir=deploy/aws output -raw push_images_to)
aws ecr get-login-password | docker login --username AWS --password-stdin "${REPO%%/*}"
docker build -t "$REPO:$TAG" . && docker push "$REPO:$TAG"     # then set `image` in production.tfvars

# 3. the sign-in secret, read from the keyboard, so that it stays out of your shell history
read -rs V && printf %s "$V" | aws secretsmanager put-secret-value --secret-id NAME_FROM_OUTPUT --secret-string file:///dev/stdin; unset V

# 4. everything else
terraform apply -var-file=production.tfvars
```

Then point the domain at `point_your_domain_at`, and accept the confirmation mail for the alarms: no alarm arrives before that. There is no AI key to store: each person adds their own in AI settings.

## Later

- **New version:** push an image with a new tag, set `image`, apply. New servers must pass the Golden self-check before old ones stop. If they don't, or 5% of requests fail, ECS puts the old version back and `apply` reports the failure.
- **Go back:** set `image` to the earlier tag and apply. The database only gains tables and columns, so earlier versions keep working.
- **Change the database password:** raise `db_password_version` by one and apply. Sign-in and saved designs fail for the minutes between the change and the last server's replacement.
- **Change the sign-in secret:** store the new value as above, then `aws ecs update-service --cluster systemcraft --service systemcraft --force-new-deployment`.
- **Restore the database:** `aws rds restore-db-instance-to-point-in-time` makes a second database as it was at any second of the last 14 days. Check it, then move over in a maintenance window.

## Choices

- **Secrets** are made by Terraform but never in its state (write-only arguments). The servers may read these two secrets and nothing else in AWS.
- **`/metrics`** is closed on the load balancer. The alarms and the dashboard use AWS's own metrics; for AI cost and quality, run Prometheus inside the VPC with `METRICS_TOKEN` (see [monitoring](../monitoring/)).
- **The firewall** only counts bodies over 8 KB instead of refusing them, because a design is larger than that. If its other rules refuse a design, the dashboard of the web ACL names the rule.
- **The rate limit and the limit on AI requests at a time** count per server. Each person's daily AI limit is shared by all of them.
