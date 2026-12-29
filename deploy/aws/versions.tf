terraform {
  required_version = ">= 1.11" # write-only arguments: the database password never enters the state
  required_providers {
    aws    = { source = "hashicorp/aws", version = "~> 6.0" }
    random = { source = "hashicorp/random", version = "~> 3.7" }
    http   = { source = "hashicorp/http", version = "~> 3.4" }
  }
  # Keep the state in S3, encrypted and locked, before anyone else uses this:
  # backend "s3" {
  #   bucket       = "your-terraform-state"
  #   key          = "systemcraft/production.tfstate"
  #   region       = "us-east-1"
  #   encrypt      = true
  #   use_lockfile = true
  # }
}

provider "aws" {
  region = var.region
  default_tags { tags = { app = var.name, managed-by = "terraform" } }
}
