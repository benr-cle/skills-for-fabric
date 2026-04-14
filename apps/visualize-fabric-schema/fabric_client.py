"""
Fabric REST API client with Azure AD authentication.

Supports authentication via:
  1. azure-identity DefaultAzureCredential (managed identity, workload identity, az login)
  2. Fallback to `az account get-access-token` subprocess call
"""

import json
import subprocess
import time
from typing import Optional
import httpx

FABRIC_API = "https://api.fabric.microsoft.com/v1"
POWERBI_API = "https://api.powerbi.com/v1.0/myorg"

FABRIC_RESOURCE = "https://api.fabric.microsoft.com"
POWERBI_RESOURCE = "https://analysis.windows.net/powerbi/api"

# Item type → REST segment mapping
_TYPE_TO_SEGMENT: dict[str, str] = {
    "Notebook": "notebooks",
    "DataPipeline": "dataPipelines",
    "SemanticModel": "semanticModels",
    "Report": "reports",
    "Lakehouse": "lakehouses",
    "Warehouse": "warehouses",
    "KQLDatabase": "kqlDatabases",
    "KQLQueryset": "kqlQuerysets",
    "SparkJobDefinition": "sparkJobDefinitions",
    "Environment": "environments",
    "MLModel": "mlModels",
    "MLExperiment": "mlExperiments",
    "Eventstream": "eventstreams",
    "VariableLibrary": "variableLibraries",
    "Dashboard": "dashboards",
}


class AuthError(Exception):
    pass


class FabricClient:
    def __init__(self):
        self._token_cache: dict[str, tuple[str, float]] = {}  # resource → (token, expiry)

    # ─── Authentication ────────────────────────────────────────────────────────

    def _get_token(self, resource: str) -> str:
        cached = self._token_cache.get(resource)
        if cached and time.time() < cached[1] - 60:
            return cached[0]

        token, expiry = self._acquire_token(resource)
        self._token_cache[resource] = (token, expiry)
        return token

    def _acquire_token(self, resource: str) -> tuple[str, float]:
        # 1. Try azure-identity
        try:
            from azure.identity import DefaultAzureCredential
            cred = DefaultAzureCredential()
            tok = cred.get_token(f"{resource}/.default")
            return tok.token, tok.expires_on
        except Exception:
            pass

        # 2. Fall back to az CLI
        try:
            result = subprocess.run(
                ["az", "account", "get-access-token", "--resource", resource, "--output", "json"],
                capture_output=True, text=True, check=True, timeout=30,
            )
            data = json.loads(result.stdout)
            # az CLI returns expiresOn as "YYYY-MM-DD HH:MM:SS.ffffff" or ISO 8601
            expiry = time.time() + 3600  # default 1h
            return data["accessToken"], expiry
        except FileNotFoundError:
            raise AuthError(
                "az CLI not found. Install Azure CLI and run `az login`, "
                "or configure a managed identity."
            )
        except subprocess.CalledProcessError as e:
            raise AuthError(
                f"az account get-access-token failed: {e.stderr}. "
                "Make sure you are logged in with `az login`."
            )

    def fabric_headers(self) -> dict:
        return {
            "Authorization": f"Bearer {self._get_token(FABRIC_RESOURCE)}",
            "Content-Type": "application/json",
        }

    def powerbi_headers(self) -> dict:
        return {
            "Authorization": f"Bearer {self._get_token(POWERBI_RESOURCE)}",
            "Content-Type": "application/json",
        }

    # ─── Workspace ────────────────────────────────────────────────────────────

    def list_workspaces(self) -> list[dict]:
        return self._paginate(f"{FABRIC_API}/workspaces", self.fabric_headers())

    def find_workspace(self, name: str) -> Optional[dict]:
        for ws in self.list_workspaces():
            if ws.get("displayName") == name:
                return ws
        return None

    # ─── Items ────────────────────────────────────────────────────────────────

    def list_items(self, workspace_id: str) -> list[dict]:
        return self._paginate(
            f"{FABRIC_API}/workspaces/{workspace_id}/items",
            self.fabric_headers(),
        )

    # ─── Item-type-specific details ───────────────────────────────────────────

    def get_lakehouse_tables(self, workspace_id: str, lakehouse_id: str) -> list[dict]:
        url = f"{FABRIC_API}/workspaces/{workspace_id}/lakehouses/{lakehouse_id}/tables"
        try:
            r = httpx.get(url, headers=self.fabric_headers(), timeout=20)
            if r.status_code == 200:
                return r.json().get("data", [])
        except Exception:
            pass
        return []

    def get_lakehouse_info(self, workspace_id: str, lakehouse_id: str) -> dict:
        url = f"{FABRIC_API}/workspaces/{workspace_id}/lakehouses/{lakehouse_id}"
        try:
            r = httpx.get(url, headers=self.fabric_headers(), timeout=20)
            if r.status_code == 200:
                return r.json()
        except Exception:
            pass
        return {}

    def get_warehouse_info(self, workspace_id: str, warehouse_id: str) -> dict:
        url = f"{FABRIC_API}/workspaces/{workspace_id}/warehouses/{warehouse_id}"
        try:
            r = httpx.get(url, headers=self.fabric_headers(), timeout=20)
            if r.status_code == 200:
                return r.json()
        except Exception:
            pass
        return {}

    def get_kql_database_info(self, workspace_id: str, db_id: str) -> dict:
        url = f"{FABRIC_API}/workspaces/{workspace_id}/kqlDatabases/{db_id}"
        try:
            r = httpx.get(url, headers=self.fabric_headers(), timeout=20)
            if r.status_code == 200:
                return r.json()
        except Exception:
            pass
        return {}

    def get_semantic_model_tables(self, workspace_id: str, dataset_id: str) -> list[dict]:
        """Power BI REST API – tables for a dataset."""
        url = f"{POWERBI_API}/groups/{workspace_id}/datasets/{dataset_id}/tables"
        try:
            r = httpx.get(url, headers=self.powerbi_headers(), timeout=20)
            if r.status_code == 200:
                return r.json().get("value", [])
        except Exception:
            pass
        return []

    def get_semantic_model_datasources(self, workspace_id: str, dataset_id: str) -> list[dict]:
        """Power BI REST API – data sources for a dataset (used for lineage)."""
        url = f"{POWERBI_API}/groups/{workspace_id}/datasets/{dataset_id}/datasources"
        try:
            r = httpx.get(url, headers=self.powerbi_headers(), timeout=20)
            if r.status_code == 200:
                return r.json().get("value", [])
        except Exception:
            pass
        return []

    def get_item_definition(
        self, workspace_id: str, item_id: str, item_type: str
    ) -> Optional[dict]:
        """Fetch item definition payload (base64-encoded parts)."""
        segment = _TYPE_TO_SEGMENT.get(item_type, item_type.lower() + "s")
        url = f"{FABRIC_API}/workspaces/{workspace_id}/{segment}/{item_id}/definition"
        try:
            r = httpx.post(url, headers=self.fabric_headers(), timeout=30)
            if r.status_code == 202:
                op_url = r.headers.get("Location") or r.headers.get("x-ms-operation-id")
                if op_url:
                    return self._poll_lro(op_url)
                return None
            if r.status_code == 200:
                return r.json()
        except Exception:
            pass
        return None

    # ─── Helpers ──────────────────────────────────────────────────────────────

    def _paginate(self, url: str, headers: dict) -> list[dict]:
        results: list[dict] = []
        while url:
            r = httpx.get(url, headers=headers, timeout=30)
            r.raise_for_status()
            data = r.json()
            results.extend(data.get("value", []))
            url = data.get("continuationUri") or data.get("@odata.nextLink")
        return results

    def _poll_lro(self, op_url: str, max_wait: int = 60) -> Optional[dict]:
        headers = self.fabric_headers()
        deadline = time.time() + max_wait
        delay = 2
        while time.time() < deadline:
            r = httpx.get(op_url, headers=headers, timeout=20)
            if r.status_code not in (200, 202):
                return None
            data = r.json()
            status = data.get("status", "Running")
            if status == "Succeeded":
                loc = data.get("resourceLocation") or data.get("Location")
                if loc:
                    res = httpx.get(loc, headers=headers, timeout=20)
                    return res.json() if res.status_code == 200 else None
                return data
            if status in ("Failed", "Cancelled"):
                return None
            time.sleep(min(delay, deadline - time.time()))
            delay = min(delay * 2, 10)
        return None
