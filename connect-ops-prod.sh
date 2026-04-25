#!/usr/bin/env bash
# Connect to the "operations prod" Fabric workspace via service principal.
# Run this script locally where api.fabric.microsoft.com is reachable.

set -euo pipefail

TENANT_ID="980f10aa-cdb6-46fc-8dc3-2e60902c5ae0"
CLIENT_ID="6b7e1598-298b-47c4-b4e4-48635ff015db"
WS_NAME="operations prod"

# Prompt for secret rather than storing it
if [[ -z "${FABRIC_CLIENT_SECRET:-}" ]]; then
  read -rsp "Enter service principal secret: " FABRIC_CLIENT_SECRET
  echo
fi

echo "Acquiring Fabric token..."
FABRIC_TOKEN=$(curl -s -X POST \
  "https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token" \
  -d "grant_type=client_credentials" \
  -d "client_id=${CLIENT_ID}" \
  --data-urlencode "client_secret=${FABRIC_CLIENT_SECRET}" \
  -d "scope=https://api.fabric.microsoft.com/.default" | jq -r '.access_token')

if [[ -z "$FABRIC_TOKEN" || "$FABRIC_TOKEN" == "null" ]]; then
  echo "ERROR: Failed to acquire token." >&2
  exit 1
fi
echo "Token acquired."

echo "Resolving workspace '${WS_NAME}'..."
WS_RESPONSE=$(curl -s -X GET \
  "https://api.fabric.microsoft.com/v1/workspaces" \
  -H "Authorization: Bearer ${FABRIC_TOKEN}")

WS_ID=$(echo "$WS_RESPONSE" | jq -r --arg name "$WS_NAME" \
  '.value[] | select(.displayName | ascii_downcase == ($name | ascii_downcase)) | .id')

if [[ -z "$WS_ID" || "$WS_ID" == "null" ]]; then
  echo "ERROR: Workspace '${WS_NAME}' not found. Available workspaces:" >&2
  echo "$WS_RESPONSE" | jq -r '.value[].displayName' >&2
  exit 1
fi

WS_DETAILS=$(echo "$WS_RESPONSE" | jq -r --arg name "$WS_NAME" \
  '.value[] | select(.displayName | ascii_downcase == ($name | ascii_downcase))')

echo ""
echo "Connected to workspace:"
echo "$WS_DETAILS" | jq .
echo ""
echo "Export these for subsequent CLI calls:"
echo "  export FABRIC_TOKEN='${FABRIC_TOKEN}'"
echo "  export FABRIC_WS_ID='${WS_ID}'"
