#!/usr/bin/env bash
# ==============================================================================
# consolidate-semantic-models.sh
# ==============================================================================
# Consolidates duplicate semantic models in a Microsoft Fabric workspace.
#
# Identifies all reports whose bound semantic model is a structural copy of the
# canonical model (as referenced by a given reference report), then rebinds
# those reports to point to the single canonical model instead.
#
# A "structural copy" is defined as a semantic model whose TMDL definition is
# byte-for-byte identical to the canonical model after normalisation (lineage
# tags are stripped because they are auto-generated GUIDs that differ per item
# even when two models were created from the same definition).
#
# Requirements: az CLI (authenticated), curl, jq, base64, sha256sum
#
# Usage:
#   ./consolidate-semantic-models.sh [OPTIONS]
#
# Options:
#   --workspace <name>            Workspace name (default: Operations_Prod)
#   --reference-report <name>     Report whose model becomes the canonical target
#                                 (default: "Capacitor - Operation Performance Report")
#   --dry-run                     Preview changes without applying them
#   --delete-orphans              After rebinding, delete models no longer
#                                 referenced by any report in the workspace
#   --help                        Show this help message
#
# Examples:
#   # Preview what would change
#   ./consolidate-semantic-models.sh --dry-run
#
#   # Apply changes and clean up orphaned models
#   ./consolidate-semantic-models.sh --delete-orphans
#
#   # Different workspace / reference report
#   ./consolidate-semantic-models.sh \
#     --workspace "Finance_Prod" \
#     --reference-report "Monthly P&L Report"
# ==============================================================================

set -euo pipefail

# ── Defaults ──────────────────────────────────────────────────────────────────
WORKSPACE_NAME="Operations_Prod"
REFERENCE_REPORT="Capacitor - Operation Performance Report"
DRY_RUN=false
DELETE_ORPHANS=false

FABRIC_BASE="https://api.fabric.microsoft.com"
FABRIC_API="${FABRIC_BASE}/v1"

# ── Argument Parsing ──────────────────────────────────────────────────────────
while [[ $# -gt 0 ]]; do
    case "$1" in
        --workspace)
            WORKSPACE_NAME="$2"; shift 2 ;;
        --reference-report)
            REFERENCE_REPORT="$2"; shift 2 ;;
        --dry-run)
            DRY_RUN=true; shift ;;
        --delete-orphans)
            DELETE_ORPHANS=true; shift ;;
        --help)
            sed -n '/^# Usage:/,/^# ==/p' "$0" | head -n -1 | sed 's/^# \?//'
            exit 0 ;;
        *)
            echo "Unknown option: $1" >&2
            echo "Run with --help for usage." >&2
            exit 1 ;;
    esac
done

# ── Logging ───────────────────────────────────────────────────────────────────
log()    { printf '[%s] %s\n'  "$(date -u +%H:%M:%S)" "$*" >&2; }
info()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn()   { printf '  \033[33m⚠\033[0m %s\n' "$*"; }
err()    { printf '  \033[31m✗\033[0m %s\n' "$*" >&2; }
action() { printf '  \033[36m→\033[0m %s\n' "$*"; }

# ── Prerequisite Check ────────────────────────────────────────────────────────
for cmd in az curl jq base64 sha256sum; do
    if ! command -v "$cmd" &>/dev/null; then
        err "Required tool not found: $cmd"
        exit 1
    fi
done

if ! az account show &>/dev/null; then
    err "Not logged in to Azure CLI. Run: az login"
    exit 1
fi

# ── Temp Directory ────────────────────────────────────────────────────────────
TMPDIR_WORK=$(mktemp -d /tmp/consolidate-models.XXXXXX)
trap 'rm -rf "$TMPDIR_WORK"' EXIT

# ── Acquire Token ─────────────────────────────────────────────────────────────
log "Acquiring Fabric API token..."
TOKEN=$(az account get-access-token \
    --resource "${FABRIC_BASE}" \
    --query accessToken --output tsv)

# ── Helper: Fabric GET ────────────────────────────────────────────────────────
fabric_get() {
    local url="$1"
    az rest --method get \
        --resource "${FABRIC_BASE}" \
        --url "$url" \
        --output json 2>/dev/null
}

# ── Helper: Fabric DELETE ─────────────────────────────────────────────────────
fabric_delete() {
    local url="$1"
    az rest --method delete \
        --resource "${FABRIC_BASE}" \
        --url "$url" 2>/dev/null
    return $?
}

# ── Helper: LRO-aware getDefinition ──────────────────────────────────────────
# Usage: get_definition <item-base-url> [format]
# Returns the definition JSON on stdout.
# item-base-url example: https://api.fabric.microsoft.com/v1/workspaces/<ws>/reports/<id>
get_definition() {
    local item_url="$1"
    local format="${2:-}"

    local endpoint="${item_url}/getDefinition"
    [[ -n "$format" ]] && endpoint="${endpoint}?format=${format}"

    local response
    response=$(curl -si -X POST "${endpoint}" \
        -H "Authorization: Bearer ${TOKEN}" \
        -H "Content-Type: application/json" \
        -d '{}' 2>/dev/null)

    local http_status
    http_status=$(echo "$response" | head -1 | awk '{print $2}')
    local body
    body=$(echo "$response" | sed '1,/^\r$/d')

    case "$http_status" in
        200)
            echo "$body"
            return 0
            ;;
        202)
            local op_url retry_after
            op_url=$(echo "$response" | grep -i '^location:' | tr -d '\r' | awk '{print $2}')
            retry_after=$(echo "$response" | grep -i '^retry-after:' | tr -d '\r' | awk '{print $2}')
            retry_after=${retry_after:-5}

            log "  getDefinition is async — polling every ${retry_after}s..."
            local attempts=0
            while [[ $attempts -lt 60 ]]; do
                sleep "$retry_after"
                local status_json status
                status_json=$(curl -s "${op_url}" -H "Authorization: Bearer ${TOKEN}")
                status=$(echo "$status_json" | jq -r '.status')
                log "  ... status: $status"
                case "$status" in
                    Succeeded)
                        curl -s "${op_url}/result" -H "Authorization: Bearer ${TOKEN}"
                        return 0
                        ;;
                    Failed)
                        err "getDefinition LRO failed: $(echo "$status_json" | jq -r '.error.message // "unknown"')"
                        return 1
                        ;;
                esac
                (( attempts++ )) || true
            done
            err "Timeout waiting for getDefinition at ${op_url}"
            return 1
            ;;
        *)
            err "HTTP ${http_status} from getDefinition (${endpoint})"
            err "Response: ${body}"
            return 1
            ;;
    esac
}

# ── Helper: LRO-aware updateDefinition ───────────────────────────────────────
# Usage: update_definition <item-base-url> <body-json-file>
update_definition() {
    local item_url="$1"
    local body_file="$2"

    local endpoint="${item_url}/updateDefinition"

    local response
    response=$(curl -si -X POST "${endpoint}" \
        -H "Authorization: Bearer ${TOKEN}" \
        -H "Content-Type: application/json" \
        -d @"${body_file}" 2>/dev/null)

    local http_status
    http_status=$(echo "$response" | head -1 | awk '{print $2}')

    case "$http_status" in
        200|204)
            return 0
            ;;
        202)
            local op_url retry_after
            op_url=$(echo "$response" | grep -i '^location:' | tr -d '\r' | awk '{print $2}')
            retry_after=$(echo "$response" | grep -i '^retry-after:' | tr -d '\r' | awk '{print $2}')
            retry_after=${retry_after:-5}

            log "  updateDefinition is async — polling every ${retry_after}s..."
            local attempts=0
            while [[ $attempts -lt 60 ]]; do
                sleep "$retry_after"
                local status_json status
                status_json=$(curl -s "${op_url}" -H "Authorization: Bearer ${TOKEN}")
                status=$(echo "$status_json" | jq -r '.status')
                log "  ... status: $status"
                case "$status" in
                    Succeeded) return 0 ;;
                    Failed)
                        err "updateDefinition LRO failed: $(echo "$status_json" | jq -r '.error.message // "unknown"')"
                        return 1
                        ;;
                esac
                (( attempts++ )) || true
            done
            err "Timeout waiting for updateDefinition at ${op_url}"
            return 1
            ;;
        *)
            local body
            body=$(echo "$response" | sed '1,/^\r$/d')
            err "HTTP ${http_status} from updateDefinition (${endpoint})"
            err "Response: ${body}"
            return 1
            ;;
    esac
}

# ── Helper: Extract model ID from report definition.pbir ─────────────────────
# Returns the semantic model GUID on stdout, or empty string on failure.
get_report_model_id() {
    local ws_id="$1"
    local report_id="$2"

    local def_json
    if ! def_json=$(get_definition "${FABRIC_API}/workspaces/${ws_id}/reports/${report_id}" 2>/dev/null); then
        return 1
    fi

    local pbir_payload
    pbir_payload=$(echo "$def_json" | jq -r \
        '.definition.parts[] | select(.path == "definition.pbir") | .payload // empty')

    if [[ -z "$pbir_payload" ]]; then
        return 1
    fi

    echo "$pbir_payload" | base64 -d | \
        jq -r '.datasetReference.byConnection.pbiModelDatabaseName // empty'
}

# ── Helper: Compute normalised structural hash for a semantic model ───────────
# Downloads TMDL, strips lineageTags from every part, sorts parts by path, and
# hashes the result. Two structurally identical models will produce the same hash.
compute_model_hash() {
    local ws_id="$1"
    local model_id="$2"

    local def_json
    if ! def_json=$(get_definition \
            "${FABRIC_API}/workspaces/${ws_id}/semanticModels/${model_id}" "TMDL"); then
        echo "ERROR"
        return 1
    fi

    # Extract all parts except .platform, decode, strip lineageTag lines, hash
    echo "$def_json" | \
        jq -r '.definition.parts[]
               | select(.path != ".platform")
               | [.path, .payload] | @tsv' | \
        sort -k1,1 | \
        while IFS=$'\t' read -r path payload; do
            printf '=== %s ===\n' "$path"
            printf '%s' "$payload" | base64 -d | grep -Ev $'^\t*lineageTag:'
        done | sha256sum | awk '{print $1}'
}

# ── Helper: Rebind report to canonical model ──────────────────────────────────
rebind_report() {
    local ws_id="$1"
    local report_id="$2"
    local target_model_id="$3"
    local target_model_name="$4"

    # Retrieve the full current definition
    local def_json
    if ! def_json=$(get_definition "${FABRIC_API}/workspaces/${ws_id}/reports/${report_id}"); then
        err "Failed to get definition for report ${report_id}"
        return 1
    fi

    # Detect format from part paths (PBIR-Legacy has report.json at root)
    local format="PBIR"
    if echo "$def_json" | jq -e \
            '.definition.parts[] | select(.path == "report.json")' &>/dev/null; then
        format="PBIR-Legacy"
    fi

    # Build the update payload:
    # - Keep all parts except .platform unchanged
    # - In definition.pbir: update pbiModelDatabaseName and connectionString
    local body_file="${TMPDIR_WORK}/rebind_${report_id}.json"
    jq -n \
        --arg fmt "$format" \
        --arg target_id "$target_model_id" \
        --arg target_name "$target_model_name" \
        --arg ws_name "$WORKSPACE_NAME" \
        --argjson parts "$(echo "$def_json" | jq \
            '[.definition.parts[] | select(.path != ".platform")]')" \
    '{
        "definition": {
            "format": $fmt,
            "parts": [
                $parts[] |
                if .path == "definition.pbir" then
                    .payload = (
                        .payload
                        | @base64d
                        | fromjson
                        | .datasetReference.byConnection.pbiModelDatabaseName = $target_id
                        | .datasetReference.byConnection.connectionString =
                            ("Data Source=powerbi://api.powerbi.com/v1.0/myorg/"
                             + $ws_name
                             + ";Initial Catalog="
                             + $target_name)
                        | tojson
                        | @base64
                    )
                else . end
            ]
        }
    }' > "$body_file"

    update_definition "${FABRIC_API}/workspaces/${ws_id}/reports/${report_id}" "$body_file"
}

# ══════════════════════════════════════════════════════════════════════════════
# MAIN
# ══════════════════════════════════════════════════════════════════════════════
echo ""
echo "╔══════════════════════════════════════════════════════════════╗"
printf  "║  Semantic Model Consolidation — %-28s║\n" "${WORKSPACE_NAME}"
echo "╚══════════════════════════════════════════════════════════════╝"
[[ "$DRY_RUN" == true ]] && echo "  ⚡ DRY RUN — no changes will be applied"
echo ""

# ── 1. Resolve workspace ──────────────────────────────────────────────────────
log "Step 1/7  Resolving workspace '${WORKSPACE_NAME}'..."
WS_ID=$(az rest --method get \
    --resource "${FABRIC_BASE}" \
    --url "${FABRIC_API}/workspaces" \
    --query "value[?displayName=='${WORKSPACE_NAME}'] | [0].id" \
    --output tsv 2>/dev/null)

if [[ -z "$WS_ID" || "$WS_ID" == "None" ]]; then
    err "Workspace '${WORKSPACE_NAME}' not found. Verify the name and your login."
    exit 1
fi
info "Workspace ID: ${WS_ID}"

# ── 2. List reports ───────────────────────────────────────────────────────────
log "Step 2/7  Listing reports..."
REPORTS_JSON=$(fabric_get "${FABRIC_API}/workspaces/${WS_ID}/reports")
REPORT_COUNT=$(echo "$REPORTS_JSON" | jq '.value | length')
info "Found ${REPORT_COUNT} reports"

# ── 3. List semantic models ───────────────────────────────────────────────────
log "Step 3/7  Listing semantic models..."
MODELS_JSON=$(fabric_get "${FABRIC_API}/workspaces/${WS_ID}/semanticModels")
MODEL_COUNT=$(echo "$MODELS_JSON" | jq '.value | length')
info "Found ${MODEL_COUNT} semantic models"

# ── 4. Identify the target model from the reference report ───────────────────
log "Step 4/7  Finding canonical model via '${REFERENCE_REPORT}'..."
REF_REPORT_ID=$(echo "$REPORTS_JSON" | jq -r \
    --arg name "$REFERENCE_REPORT" \
    '.value[] | select(.displayName == $name) | .id')

if [[ -z "$REF_REPORT_ID" ]]; then
    err "Reference report '${REFERENCE_REPORT}' not found in workspace."
    echo ""
    echo "Available reports:"
    echo "$REPORTS_JSON" | jq -r '.value[].displayName' | sort | sed 's/^/  - /'
    exit 1
fi

TARGET_MODEL_ID=$(get_report_model_id "$WS_ID" "$REF_REPORT_ID")
if [[ -z "$TARGET_MODEL_ID" ]]; then
    err "Could not determine semantic model for '${REFERENCE_REPORT}'."
    err "The report definition.pbir may use an unsupported reference format."
    exit 1
fi

TARGET_MODEL_NAME=$(echo "$MODELS_JSON" | jq -r \
    --arg id "$TARGET_MODEL_ID" \
    '.value[] | select(.id == $id) | .displayName')

if [[ -z "$TARGET_MODEL_NAME" || "$TARGET_MODEL_NAME" == "null" ]]; then
    err "Target model ID ${TARGET_MODEL_ID} not found in model list."
    err "It may reside in a different workspace or have been deleted."
    exit 1
fi

info "Canonical model: '${TARGET_MODEL_NAME}' (${TARGET_MODEL_ID})"

# ── 5. Read every report's model binding ──────────────────────────────────────
log "Step 5/7  Reading report → model bindings..."
echo ""

# report_bindings file: tab-separated  report_id <TAB> model_id <TAB> report_name
BINDINGS_FILE="${TMPDIR_WORK}/bindings.tsv"
: > "$BINDINGS_FILE"

while IFS=$'\t' read -r report_id report_name; do
    model_id=$(get_report_model_id "$WS_ID" "$report_id" 2>/dev/null || true)
    if [[ -n "$model_id" ]]; then
        printf '%s\t%s\t%s\n' "$report_id" "$model_id" "$report_name" >> "$BINDINGS_FILE"
        log "  '${report_name}' → ${model_id}"
    else
        warn "'${report_name}' — could not read definition.pbir (skipping)"
    fi
done < <(echo "$REPORTS_JSON" | jq -r '.value[] | [.id, .displayName] | @tsv')

# ── 6. Find duplicate models (structural copies of the canonical) ─────────────
log "Step 6/7  Identifying structural duplicates of canonical model..."
echo ""

log "  Computing fingerprint for canonical model '${TARGET_MODEL_NAME}'..."
TARGET_HASH=$(compute_model_hash "$WS_ID" "$TARGET_MODEL_ID")
info "Canonical fingerprint: ${TARGET_HASH:0:16}…"

# Collect unique model IDs referenced by reports, excluding the canonical
UNIQUE_MODELS=$(awk -F'\t' '{print $2}' "$BINDINGS_FILE" | sort -u | grep -v "^${TARGET_MODEL_ID}$" || true)

DUPLICATES_FILE="${TMPDIR_WORK}/duplicates.txt"  # one model_id per line
: > "$DUPLICATES_FILE"

if [[ -n "$UNIQUE_MODELS" ]]; then
    while IFS= read -r model_id; do
        model_name=$(echo "$MODELS_JSON" | jq -r \
            --arg id "$model_id" '.value[] | select(.id == $id) | .displayName')
        [[ -z "$model_name" || "$model_name" == "null" ]] && model_name="(unknown)"

        log "  Fingerprinting '${model_name}'..."
        hash=$(compute_model_hash "$WS_ID" "$model_id" 2>/dev/null || echo "ERROR")

        if [[ "$hash" == "ERROR" ]]; then
            warn "'${model_name}' — could not retrieve TMDL definition (skipping)"
        elif [[ "$hash" == "$TARGET_HASH" ]]; then
            info "DUPLICATE: '${model_name}' is structurally identical to canonical"
            echo "$model_id" >> "$DUPLICATES_FILE"
        else
            log "  DIFFERENT structure: '${model_name}' — leaving untouched"
        fi
    done <<< "$UNIQUE_MODELS"
else
    log "  No other models referenced by reports — nothing to compare."
fi

DUPLICATE_COUNT=$(wc -l < "$DUPLICATES_FILE" | tr -d ' ')

if [[ "$DUPLICATE_COUNT" -eq 0 ]]; then
    echo ""
    info "No duplicate models found. All reports already point to distinct models."
    echo ""
    exit 0
fi

echo ""
info "Found ${DUPLICATE_COUNT} duplicate model(s)"

# ── 7. Rebind reports pointing to duplicate models ────────────────────────────
log "Step 7/7  Rebinding reports..."
echo ""

REBOUND=0
FAILED=0

while IFS=$'\t' read -r report_id model_id report_name; do
    # Skip reports already pointing to the canonical model
    [[ "$model_id" == "$TARGET_MODEL_ID" ]] && continue

    # Skip if this model_id is NOT a duplicate of the canonical
    if ! grep -qx "$model_id" "$DUPLICATES_FILE" 2>/dev/null; then
        continue
    fi

    old_model_name=$(echo "$MODELS_JSON" | jq -r \
        --arg id "$model_id" '.value[] | select(.id == $id) | .displayName')
    [[ -z "$old_model_name" || "$old_model_name" == "null" ]] && old_model_name="(unknown)"

    action "'${report_name}'"
    action "  from: '${old_model_name}' (${model_id})"
    action "  to:   '${TARGET_MODEL_NAME}' (${TARGET_MODEL_ID})"

    if [[ "$DRY_RUN" == true ]]; then
        info "  [DRY RUN] Would rebind — skipping"
        (( REBOUND++ )) || true
    else
        if rebind_report "$WS_ID" "$report_id" "$TARGET_MODEL_ID" "$TARGET_MODEL_NAME"; then
            info "  Rebound successfully"
            (( REBOUND++ )) || true
        else
            err "  Failed to rebind '${report_name}'"
            (( FAILED++ )) || true
        fi
    fi
    echo ""

done < "$BINDINGS_FILE"

# ── Summary ───────────────────────────────────────────────────────────────────
echo "══════════════════════════════════════════════════════════════"
echo "  Summary"
echo "══════════════════════════════════════════════════════════════"
[[ "$DRY_RUN" == true ]] && echo "  Mode:           DRY RUN (no changes applied)"
echo "  Duplicate models found:   ${DUPLICATE_COUNT}"
if [[ "$DRY_RUN" == true ]]; then
    echo "  Reports to rebind:        ${REBOUND}"
else
    echo "  Reports rebound:          ${REBOUND}"
    [[ "$FAILED" -gt 0 ]] && echo "  Rebind failures:          ${FAILED}"
fi

# ── Optional: Delete orphaned models ─────────────────────────────────────────
if [[ "$DELETE_ORPHANS" == true ]] && [[ "$DRY_RUN" == false ]]; then
    echo ""
    log "Checking for orphaned semantic models..."

    # After rebinding, re-read all report bindings to find models no longer used
    CURRENT_MODELS_IN_USE=()
    while IFS=$'\t' read -r report_id _ _; do
        live_model=$(get_report_model_id "$WS_ID" "$report_id" 2>/dev/null || true)
        [[ -n "$live_model" ]] && CURRENT_MODELS_IN_USE+=("$live_model")
    done < <(echo "$REPORTS_JSON" | jq -r '.value[] | [.id, .displayName] | @tsv')

    echo "${CURRENT_MODELS_IN_USE[@]+"${CURRENT_MODELS_IN_USE[@]}"}" | tr ' ' '\n' | sort -u \
        > "${TMPDIR_WORK}/models_in_use.txt"

    DELETED=0
    while IFS= read -r dup_model_id; do
        if ! grep -qx "$dup_model_id" "${TMPDIR_WORK}/models_in_use.txt"; then
            dup_name=$(echo "$MODELS_JSON" | jq -r \
                --arg id "$dup_model_id" '.value[] | select(.id == $id) | .displayName')
            action "Deleting orphaned model: '${dup_name}' (${dup_model_id})"
            if fabric_delete "${FABRIC_API}/workspaces/${WS_ID}/semanticModels/${dup_model_id}"; then
                info "Deleted '${dup_name}'"
                (( DELETED++ )) || true
            else
                err "Failed to delete '${dup_name}'"
            fi
        fi
    done < "$DUPLICATES_FILE"

    echo "  Orphaned models deleted: ${DELETED}"
elif [[ "$DELETE_ORPHANS" == true ]] && [[ "$DRY_RUN" == true ]]; then
    echo "  Orphaned models:          ${DUPLICATE_COUNT} (would delete with --delete-orphans, not in dry-run)"
fi

echo ""
[[ "$FAILED" -gt 0 ]] && exit 1 || exit 0
