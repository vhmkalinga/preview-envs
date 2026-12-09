locals {
  tls_enabled = var.letsencrypt_email != ""
  scheme      = local.tls_enabled ? "https" : "http"
  argocd_host = "argocd.${var.preview_base_domain}"
  hook_host   = "previews.${var.preview_base_domain}"
}

# ── ArgoCD ───────────────────────────────────────────────────────────────────

resource "helm_release" "argocd" {
  name             = "argocd"
  namespace        = "argocd"
  create_namespace = true
  repository       = "https://argoproj.github.io/argo-helm"
  chart            = "argo-cd"
  version          = var.argocd_chart_version
  wait             = true

  values = [yamlencode({
    configs = {
      params = { "server.insecure" = true } # TLS terminates at Traefik
      # Same secret as the GitHub App, so relayed webhooks verify.
      secret = { githubSecret = var.github_webhook_secret }
      cm     = { url = "${local.scheme}://${local.argocd_host}" }
    }
    server = {
      ingress = {
        enabled          = true
        ingressClassName = "traefik"
        hostname         = local.argocd_host
        tls              = local.tls_enabled
        annotations      = local.tls_enabled ? { "cert-manager.io/cluster-issuer" = "letsencrypt" } : {}
      }
    }
    # Small single-node footprint.
    redis      = { resources = { requests = { cpu = "50m", memory = "64Mi" } } }
    dex        = { enabled = false }
    controller = { resources = { requests = { cpu = "250m", memory = "512Mi" } } }
  })]
}

# GitHub App credentials, in the format ArgoCD's pull-request generator
# (appSecretName) and repository access both understand.
resource "kubernetes_secret" "argocd_github_app" {
  metadata {
    name      = "github-app"
    namespace = "argocd"
    labels    = { "argocd.argoproj.io/secret-type" = "repo-creds" }
  }
  data = {
    type                    = "git"
    url                     = "https://github.com/${var.github_owner}"
    githubAppID             = var.github_app_id
    githubAppInstallationID = var.github_app_installation_id
    githubAppPrivateKey     = file(var.github_app_private_key_path)
  }
  depends_on = [helm_release.argocd]
}

# ── Controller secret ────────────────────────────────────────────────────────

resource "kubernetes_namespace" "system" {
  metadata { name = "preview-system" }
}

resource "kubernetes_secret" "controller_github" {
  metadata {
    name      = "preview-controller-github"
    namespace = kubernetes_namespace.system.metadata[0].name
  }
  data = {
    "app-id"         = var.github_app_id
    "private-key"    = file(var.github_app_private_key_path)
    "webhook-secret" = var.github_webhook_secret
  }
}

# ── Optional: TLS ────────────────────────────────────────────────────────────

resource "helm_release" "cert_manager" {
  count            = local.tls_enabled ? 1 : 0
  name             = "cert-manager"
  namespace        = "cert-manager"
  create_namespace = true
  repository       = "https://charts.jetstack.io"
  chart            = "cert-manager"
  version          = "v1.16.2"
  values           = [yamlencode({ crds = { enabled = true } })]
}

# ── Optional: OpenCost ───────────────────────────────────────────────────────

resource "helm_release" "prometheus" {
  count            = var.enable_opencost ? 1 : 0
  name             = "prometheus"
  namespace        = "opencost"
  create_namespace = true
  repository       = "https://prometheus-community.github.io/helm-charts"
  chart            = "prometheus"
  version          = "25.30.1"
  values = [yamlencode({
    alertmanager                  = { enabled = false }
    "prometheus-pushgateway"      = { enabled = false }
    server = {
      retention        = "15d"
      persistentVolume = { size = "8Gi" }
      global           = { scrape_interval = "1m" }
    }
  })]
}

resource "helm_release" "opencost" {
  count      = var.enable_opencost ? 1 : 0
  name       = "opencost"
  namespace  = "opencost"
  repository = "https://opencost.github.io/opencost-helm-chart"
  chart      = "opencost"
  version    = "1.43.2"
  values = [yamlencode({
    opencost = {
      prometheus = { internal = { serviceName = "prometheus-server", namespaceName = "opencost", port = 80 } }
      ui         = { enabled = false }
      # Same custom prices as the metered path, so both sources agree.
      customPricing = {
        enabled  = true
        provider = "custom"
        costModel = {
          CPU     = tostring(var.prices.cpu_core_hour)
          RAM     = tostring(var.prices.memory_gb_hour)
          storage = tostring(var.prices.storage_gb_month / 730)
        }
      }
    }
  })]
  depends_on = [helm_release.prometheus]
}

# ── Bootstrap: from here on, ArgoCD deploys everything from git ─────────────

resource "helm_release" "bootstrap" {
  name       = "preview-bootstrap"
  namespace  = "argocd"
  repository = "https://argoproj.github.io/argo-helm"
  chart      = "argocd-apps"
  version    = "2.0.2"

  values = [yamlencode({
    applications = {
      "preview-controller" = {
        namespace = "argocd"
        project   = "default"
        source = {
          repoURL        = var.gitops_repo_url
          targetRevision = var.gitops_revision
          path           = "charts/preview-controller"
          helm = {
            valuesObject = {
              image  = { repository = var.controller_image, tag = var.controller_image_tag }
              github = { existingSecret = kubernetes_secret.controller_github.metadata[0].name }
              preview = {
                baseDomain = var.preview_base_domain
                scheme     = local.scheme
                label      = var.preview_label
                argocdUrl  = "${local.scheme}://${local.argocd_host}"
              }
              cost = {
                opencostUrl    = var.enable_opencost ? "http://opencost.opencost.svc:9003" : ""
                cpuCoreHour    = tostring(var.prices.cpu_core_hour)
                memoryGbHour   = tostring(var.prices.memory_gb_hour)
                storageGbMonth = tostring(var.prices.storage_gb_month)
              }
              ingress = {
                webhookHost = local.hook_host
                tls         = { enabled = local.tls_enabled }
              }
            }
          }
        }
        destination = { server = "https://kubernetes.default.svc", namespace = "preview-system" }
        syncPolicy  = { automated = { prune = true, selfHeal = true } }
      }
      "preview-platform" = {
        namespace = "argocd"
        project   = "default"
        source = {
          repoURL        = var.gitops_repo_url
          targetRevision = var.gitops_revision
          path           = "charts/preview-platform"
          helm = {
            valuesObject = {
              gitops     = { repoURL = var.gitops_repo_url, targetRevision = var.gitops_revision, chartPath = "charts/preview-env" }
              baseDomain = var.preview_base_domain
              label      = var.preview_label
              tls        = { enabled = local.tls_enabled, clusterIssuer = "letsencrypt", acmeEmail = var.letsencrypt_email }
              repos      = var.preview_repos
            }
          }
        }
        destination = { server = "https://kubernetes.default.svc", namespace = "argocd" }
        syncPolicy  = { automated = { prune = true, selfHeal = true } }
      }
    }
  })]

  depends_on = [kubernetes_secret.argocd_github_app, kubernetes_secret.controller_github]
}
