output "github_app_webhook_url" {
  description = "Paste into the GitHub App's Webhook URL."
  value       = "${local.scheme}://${local.hook_host}/webhooks/github"
}

output "argocd_url" {
  value = "${local.scheme}://${local.argocd_host}"
}

output "argocd_admin_password" {
  value = "kubectl --kubeconfig ${var.kubeconfig_path} -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d"
}

output "cost_report" {
  value = "kubectl --kubeconfig ${var.kubeconfig_path} -n preview-system port-forward svc/preview-controller 8080:80  # then open http://localhost:8080/costs"
}
