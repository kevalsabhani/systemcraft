output "point_your_domain_at" {
  description = "Make a CNAME (or a Route 53 alias) from the domain to this name."
  value       = aws_lb.main.dns_name
}

output "sign_in_return_address" {
  description = "Register this redirect address at your identity provider."
  value       = "https://${var.domain}/auth/callback"
}

output "push_images_to" {
  value = aws_ecr_repository.main.repository_url
}

output "secret_to_fill_in" {
  value = aws_secretsmanager_secret.oidc.name
}
