output "public_ip" {
  value = aws_eip.node.public_ip
}

output "preview_base_domain" {
  description = "Wildcard DNS with no setup: pr-42-app.<ip>.nip.io resolves to the node."
  value       = "${aws_eip.node.public_ip}.nip.io"
}

output "ssh" {
  value = "ssh ubuntu@${aws_eip.node.public_ip}"
}

output "fetch_kubeconfig" {
  description = "Run once k3s is up (about 2 minutes after apply)."
  value       = "../../../scripts/fetch-kubeconfig.sh ${aws_eip.node.public_ip}"
}

output "prices" {
  description = "Feed these to the platform stack so preview costs add up to the node bill."
  value = {
    cpu_core_hour    = floor(local.gb_hour_price * local.cpu_to_gb_ratio * 1e6 + 0.5) / 1e6
    memory_gb_hour   = floor(local.gb_hour_price * 1e6 + 0.5) / 1e6
    storage_gb_month = var.ebs_gb_month_price
  }
}

output "monthly_platform_cost_usd" {
  description = "Fixed cost of the platform itself (node + disk + Elastic IP), before any previews."
  value       = floor((var.node_hourly_price * 730 + var.disk_gb * var.ebs_gb_month_price + 0.005 * 730) * 100 + 0.5) / 100
}
