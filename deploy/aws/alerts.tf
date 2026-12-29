# CloudWatch cannot send to a topic with AWS's own SNS key, and an alarm says nothing secret.
#trivy:ignore:AWS-0095
resource "aws_sns_topic" "alerts" {
  name = "${var.name}-alerts"
}

resource "aws_sns_topic_subscription" "email" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

locals {
  lb     = { LoadBalancer = aws_lb.main.arn_suffix }
  target = { LoadBalancer = aws_lb.main.arn_suffix, TargetGroup = aws_lb_target_group.app.arn_suffix }
  db     = { DBInstanceIdentifier = aws_db_instance.main.identifier }
  # what the plan promises, and what a person can act on
  alarms = {
    no-server      = { about = "Fewer than one healthy server.", ns = "AWS/ApplicationELB", metric = "HealthyHostCount", dims = local.target, stat = "Minimum", op = "LessThanThreshold", limit = 1, minutes = 2, missing = "breaching" }
    sick-server    = { about = "A server fails its self-check.", ns = "AWS/ApplicationELB", metric = "UnHealthyHostCount", dims = local.target, stat = "Maximum", op = "GreaterThanThreshold", limit = 0, minutes = 10, missing = "notBreaching" }
    db-cpu         = { about = "The database runs over 80% CPU.", ns = "AWS/RDS", metric = "CPUUtilization", dims = local.db, stat = "Average", op = "GreaterThanThreshold", limit = 80, minutes = 15, missing = "notBreaching" }
    db-disk        = { about = "The database has under 5 GB free.", ns = "AWS/RDS", metric = "FreeStorageSpace", dims = local.db, stat = "Minimum", op = "LessThanThreshold", limit = 5e9, minutes = 10, missing = "notBreaching" }
    db-connections = { about = "The database has over 200 connections.", ns = "AWS/RDS", metric = "DatabaseConnections", dims = local.db, stat = "Maximum", op = "GreaterThanThreshold", limit = 200, minutes = 10, missing = "notBreaching" }
  }
}

resource "aws_cloudwatch_metric_alarm" "watch" {
  for_each            = local.alarms
  alarm_name          = "${var.name}-${each.key}"
  alarm_description   = "${each.value.about} See docs/OPERATIONS.md."
  namespace           = each.value.ns
  metric_name         = each.value.metric
  dimensions          = each.value.dims
  statistic           = each.value.stat
  comparison_operator = each.value.op
  threshold           = each.value.limit
  period              = 60
  evaluation_periods  = each.value.minutes
  treat_missing_data  = each.value.missing
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]
}

# 5% or more of requests fail, once there are 20 in five minutes. A deployment that sets it off is undone.
resource "aws_cloudwatch_metric_alarm" "errors" {
  alarm_name          = "${var.name}-errors"
  alarm_description   = "Server errors: 5% or more of requests. See docs/OPERATIONS.md."
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 5
  evaluation_periods  = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]
  metric_query {
    id          = "share"
    label       = "failed requests, %"
    expression  = "IF(all >= 20, 100 * (FILL(app, 0) + FILL(lb, 0)) / all, 0)"
    return_data = true
  }
  dynamic "metric_query" {
    for_each = { all = "RequestCount", app = "HTTPCode_Target_5XX_Count", lb = "HTTPCode_ELB_5XX_Count" }
    content {
      id = metric_query.key
      metric {
        namespace   = "AWS/ApplicationELB"
        metric_name = metric_query.value
        dimensions  = local.lb
        stat        = "Sum"
        period      = 300
      }
    }
  }
}

resource "aws_budgets_budget" "month" {
  name         = var.name
  budget_type  = "COST"
  limit_amount = tostring(var.monthly_budget_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"
  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.alert_email]
  }
  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = [var.alert_email]
  }
}

resource "aws_cloudwatch_dashboard" "main" {
  dashboard_name = var.name
  dashboard_body = jsonencode({ widgets = [for i, w in [
    { title = "Requests and errors", stat = "Sum", metrics = [["AWS/ApplicationELB", "RequestCount", "LoadBalancer", local.lb.LoadBalancer], [".", "HTTPCode_Target_5XX_Count", ".", "."], [".", "HTTPCode_ELB_5XX_Count", ".", "."]] },
    { title = "Time to answer, seconds (95th percentile, AI included)", stat = "p95", metrics = [["AWS/ApplicationELB", "TargetResponseTime", "LoadBalancer", local.lb.LoadBalancer]] },
    { title = "Servers: CPU and memory, %", stat = "Average", metrics = [["AWS/ECS", "CPUUtilization", "ClusterName", aws_ecs_cluster.main.name, "ServiceName", var.name], [".", "MemoryUtilization", ".", ".", ".", "."]] },
    { title = "Database: CPU, %", stat = "Average", metrics = [["AWS/RDS", "CPUUtilization", "DBInstanceIdentifier", local.db.DBInstanceIdentifier]] },
    { title = "Database: connections", stat = "Maximum", metrics = [["AWS/RDS", "DatabaseConnections", "DBInstanceIdentifier", local.db.DBInstanceIdentifier]] },
    { title = "Database: free storage, bytes", stat = "Minimum", metrics = [["AWS/RDS", "FreeStorageSpace", "DBInstanceIdentifier", local.db.DBInstanceIdentifier]] },
    ] : { type = "metric", width = 12, height = 6, x = (i % 2) * 12, y = floor(i / 2) * 6,
  properties = merge(w, { region = var.region, period = 300, view = "timeSeries" }) }] })
}
