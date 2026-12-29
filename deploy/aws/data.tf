# ---- secrets. Terraform makes them; only their names are in the state, never a value.
ephemeral "random_password" "db" {
  length  = 32
  special = false # it goes into a connection
}

resource "aws_secretsmanager_secret" "db" {
  name_prefix = "${var.name}-db-password-"
  description = "SystemCraft database password"
}

resource "aws_secretsmanager_secret_version" "db" {
  secret_id                = aws_secretsmanager_secret.db.id
  secret_string_wo         = ephemeral.random_password.db.result
  secret_string_wo_version = var.db_password_version
}

# read back, so that the database gets what was stored even when a run was interrupted between the two
ephemeral "aws_secretsmanager_secret_version" "db" {
  secret_id  = aws_secretsmanager_secret.db.id
  version_id = aws_secretsmanager_secret_version.db.version_id
}

variable "db_password_version" {
  description = "Raise it by one to change the database password. The servers are then replaced one by one."
  type        = number
  default     = 1
}

# you fill this in once, by hand: see README.md
resource "aws_secretsmanager_secret" "oidc" {
  name_prefix = "${var.name}-oidc-secret-"
  description = "SystemCraft: client secret at the identity provider"
}

# ---- database
resource "aws_db_subnet_group" "main" {
  name_prefix = "${var.name}-"
  subnet_ids  = aws_subnet.private[*].id
}

resource "aws_db_parameter_group" "main" {
  name_prefix = "${var.name}-"
  family      = "postgres16"
  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }
  parameter {
    name  = "log_min_duration_statement"
    value = "500" # ms
  }
  lifecycle { create_before_destroy = true }
}

resource "aws_db_instance" "main" {
  identifier_prefix = "${var.name}-"
  engine            = "postgres"
  engine_version    = "16"
  instance_class    = var.database_class
  multi_az          = var.database_standby

  allocated_storage     = 50
  max_allocated_storage = 200
  storage_type          = "gp3"
  storage_encrypted     = true

  db_name             = "systemcraft"
  username            = "systemcraft"
  password_wo         = ephemeral.aws_secretsmanager_secret_version.db.secret_string
  password_wo_version = var.db_password_version

  db_subnet_group_name   = aws_db_subnet_group.main.name
  vpc_security_group_ids = [aws_security_group.db.id]
  parameter_group_name   = aws_db_parameter_group.main.name
  ca_cert_identifier     = "rds-ca-rsa2048-g1"

  backup_retention_period         = 14 # any second of the last 14 days can be restored
  backup_window                   = "03:00-04:00"
  maintenance_window              = "sun:04:30-sun:05:30"
  copy_tags_to_snapshot           = true
  enabled_cloudwatch_logs_exports = ["postgresql"]

  deletion_protection       = var.protect
  skip_final_snapshot       = !var.protect
  final_snapshot_identifier = "${var.name}-last"
}
