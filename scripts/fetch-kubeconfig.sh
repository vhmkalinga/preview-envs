#!/usr/bin/env bash
# Copy the k3s kubeconfig off the node and point it at the public IP.
set -euo pipefail
IP="${1:?usage: fetch-kubeconfig.sh <node-public-ip>}"
OUT="${KUBECONFIG_OUT:-$HOME/.kube/preview-platform.yaml}"
mkdir -p "$(dirname "$OUT")"
until ssh -o StrictHostKeyChecking=accept-new "ubuntu@$IP" 'sudo test -f /etc/rancher/k3s/k3s.yaml'; do
  echo "waiting for k3s to finish installing..."; sleep 10
done
ssh "ubuntu@$IP" 'sudo cat /etc/rancher/k3s/k3s.yaml' | sed "s#https://127.0.0.1:6443#https://$IP:6443#" > "$OUT"
chmod 600 "$OUT"
echo "wrote $OUT  →  export KUBECONFIG=$OUT"
