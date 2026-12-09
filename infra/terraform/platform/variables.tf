variable "kubeconfig_path" {
  type    = string
  default = "~/.kube/preview-platform.yaml"
}

variable "preview_base_domain" {
  description = "From the cluster stack's preview_base_domain output (or your own wildcard domain)."
  type        = string
}

variable "gitops_repo_url" {
  description = "This repository: ArgoCD deploys the charts from it."
  type        = string
}

variable "gitops_revision" {
  type    = string
  default = "main"
}

variable "github_app_id" {
  type = string
}

variable "github_app_installation_id" {
  description = "Installation of the App on your org/user (Settings → GitHub Apps → Configure; the number in the URL)."
  type        = string
}

variable "github_app_private_key_path" {
  type = string
}

variable "github_webhook_secret" {
  type      = string
  sensitive = true
}

variable "github_owner" {
  description = "Org or user that owns the preview repositories (scopes ArgoCD's repo credentials)."
  type        = string
}

variable "controller_image" {
  type    = string
  default = "ghcr.io/OWNER/preview-controller"
}

variable "controller_image_tag" {
  type    = string
  default = "0.1.0"
}

variable "preview_repos" {
  description = "Repositories that get a preview per PR."
  type = list(object({
    owner  = string
    name   = string
    image  = string
    values = optional(any, {})
  }))
}

variable "preview_label" {
  description = "Only PRs with this label get previews. Empty = every PR."
  type        = string
  default     = ""
}

variable "letsencrypt_email" {
  description = "Set to enable HTTPS via cert-manager + Let's Encrypt. Needs a real domain: nip.io shares Let's Encrypt's rate limit with everyone."
  type        = string
  default     = ""
}

variable "prices" {
  description = "From the cluster stack's prices output."
  type = object({
    cpu_core_hour    = number
    memory_gb_hour   = number
    storage_gb_month = number
  })
}

variable "enable_opencost" {
  description = "Install Prometheus + OpenCost and use them for final per-preview costs. Adds ~600 MiB of memory overhead."
  type        = bool
  default     = false
}

variable "argocd_chart_version" {
  type    = string
  default = "7.7.11"
}
