variable "name" {
  description = "Prefix of every resource. Use another one for staging, for example systemcraft-staging."
  type        = string
  default     = "systemcraft"
}

variable "region" {
  type    = string
  default = "us-east-1"
}

variable "zones" {
  description = "Two availability zones of the region."
  type        = list(string)
  default     = ["us-east-1a", "us-east-1b"]
  validation {
    condition     = length(var.zones) == 2 && length(distinct(var.zones)) == 2
    error_message = "Name two different zones."
  }
}

variable "domain" {
  description = "Where people open the app, for example systemcraft.example.com."
  type        = string
}

variable "certificate_arn" {
  description = "ARN of an ACM certificate for the domain, in the same region."
  type        = string
}

variable "image" {
  description = "The image to run, with its digest or an exact tag, for example 123456789012.dkr.ecr.us-east-1.amazonaws.com/systemcraft:8d68d32."
  type        = string
  validation {
    condition     = !endswith(var.image, ":latest") && can(regex("[:@][^/]+$", var.image))
    error_message = "Name an exact tag or digest, not latest: a rollback must know what to go back to."
  }
}

variable "open_to" {
  description = "Address ranges that may open the app. Set your office or VPN ranges for an internal pilot."
  type        = list(string)
  default     = ["0.0.0.0/0"]
}

variable "alert_email" {
  description = "Who gets the alarms. AWS sends a confirmation mail first, and nothing until it is accepted."
  type        = string
}

variable "oidc_issuer" {
  description = "Your identity provider's issuer address."
  type        = string
}

variable "oidc_client_id" {
  type = string
}

variable "oidc_allowed_domains" {
  description = "E-mail domains that may sign in, separated by commas. Empty means anyone your provider lets in."
  type        = string
  default     = ""
}

variable "live_ai" {
  description = "May people use AI with their own API key? false stops every call to the AI provider; answers from code go on."
  type        = bool
  default     = true
}

variable "servers" {
  type    = object({ min = number, max = number })
  default = { min = 2, max = 4 }
  validation {
    condition     = var.servers.min >= 1 && var.servers.max >= var.servers.min
    error_message = "min must be at least 1, and max at least min."
  }
}

variable "database_class" {
  type    = string
  default = "db.t4g.medium"
}

variable "database_standby" {
  description = "A standby in the second zone. Turn it off for staging only."
  type        = bool
  default     = true
}

variable "nat_per_zone" {
  description = "One NAT gateway in each zone. With one, sign-in and AI stop when its zone fails; the rest keeps working."
  type        = bool
  default     = false
}

variable "protect" {
  description = "Refuse to delete the database and the load balancer. Turn it off for staging only."
  type        = bool
  default     = true
}

variable "monthly_budget_usd" {
  description = "AWS mails alert_email at 80% of this, and when the forecast passes it."
  type        = number
  default     = 500
}
