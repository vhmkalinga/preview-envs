variable "name" {
  description = "Prefix for every resource."
  type        = string
  default     = "preview-platform"
}

variable "region" {
  type    = string
  default = "us-east-1"
}

variable "instance_type" {
  description = "Single k3s node. t3.large (2 vCPU / 8 GiB) fits roughly 8-10 small previews."
  type        = string
  default     = "t3.large"
}

variable "node_hourly_price" {
  description = "On-demand price of instance_type in USD/hour. Used to derive the per-core and per-GiB rates the controller charges previews."
  type        = number
  default     = 0.0832
}

variable "disk_gb" {
  type    = number
  default = 60
}

variable "ebs_gb_month_price" {
  description = "gp3 price, USD per GB-month."
  type        = number
  default     = 0.08
}

variable "k3s_version" {
  description = "Pinned k3s release. >= 1.30 for ValidatingAdmissionPolicy."
  type        = string
  default     = "v1.31.4+k3s1"
}

variable "admin_cidr" {
  description = "CIDR allowed to reach SSH (22) and the Kubernetes API (6443), e.g. your IP as x.x.x.x/32."
  type        = string
}

variable "ssh_public_key" {
  description = "Public key installed for the ubuntu user."
  type        = string
}
