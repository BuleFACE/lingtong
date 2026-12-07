#!/bin/bash
# Idempotent ACCEPT rules for coturn TURN/STUN.
# Applied at boot by coturn-firewall.service; safe to re-run.
# Does not touch docker / k3s chains.
set -e

ensure() {
  iptables -C "$@" 2>/dev/null || iptables -I INPUT "$@"
}

# STUN/TURN plaintext port (TCP + UDP)
ensure -p tcp --dport 3478 -j ACCEPT
ensure -p udp --dport 3478 -j ACCEPT
# TLS/DTLS port (reserved; inactive until a certificate is provisioned)
ensure -p tcp --dport 5349 -j ACCEPT
# TURN relay endpoints (UDP)
ensure -p udp --dport 49152:49200 -j ACCEPT
