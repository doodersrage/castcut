#!/usr/bin/env bash
# Print what holds the e2e test server port when a CI run fails (e.g. EADDRINUSE 47832, #988).
# Never fails the job itself; always exits 0.
PORT="${1:-47832}"
if command -v ss >/dev/null 2>&1; then
  echo "Sockets on port ${PORT}:"
  ss -tanp "( sport = :${PORT} or dport = :${PORT} )" || true
else
  echo "ss not available"
fi
if command -v sysctl >/dev/null 2>&1; then
  sysctl net.ipv4.ip_local_reserved_ports || true
fi
exit 0
