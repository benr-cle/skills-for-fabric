"""
Fabric Schema Visualizer – FastAPI backend

Endpoints:
  GET  /                          → serve index.html
  GET  /api/status                → auth + connectivity check
  GET  /api/workspaces            → list accessible workspaces
  GET  /api/graph/{workspace}     → full schema + lineage graph for a workspace
  GET  /api/item/{ws}/{item_id}   → detailed schema for one item

Run with:
  pip install -r requirements.txt
  uvicorn main:app --reload --port 8000
"""

import os
import time
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from fabric_client import AuthError, FabricClient
from lineage_builder import LineageBuilder
from schema_discovery import SchemaDiscovery

# ─── App setup ────────────────────────────────────────────────────────────────

app = FastAPI(title="Fabric Schema Visualizer", version="1.0.0")
STATIC_DIR = Path(__file__).parent / "static"
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

# Shared singletons (initialised lazily so import errors surface at request time)
_client: FabricClient | None = None
_discovery: SchemaDiscovery | None = None
_builder = LineageBuilder()

# Simple in-process cache: workspace_name → (graph_data, cached_at)
_graph_cache: dict[str, tuple[dict, float]] = {}
CACHE_TTL = 300  # 5 minutes


def get_client() -> FabricClient:
    global _client, _discovery
    if _client is None:
        _client = FabricClient()
        _discovery = SchemaDiscovery(_client)
    return _client


def get_discovery() -> SchemaDiscovery:
    get_client()
    return _discovery  # type: ignore[return-value]


# ─── Routes ───────────────────────────────────────────────────────────────────


@app.get("/", include_in_schema=False)
async def root():
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/api/status")
async def status():
    """Verify Azure authentication and Fabric API reachability."""
    try:
        client = get_client()
        token = client._get_token("https://api.fabric.microsoft.com")
        return {
            "authenticated": True,
            "token_prefix": token[:12] + "…",
            "message": "Azure AD authentication successful",
        }
    except AuthError as e:
        raise HTTPException(401, detail=str(e))
    except Exception as e:
        raise HTTPException(500, detail=f"Unexpected error: {e}")


@app.get("/api/workspaces")
async def list_workspaces():
    """Return all workspaces accessible to the current identity."""
    try:
        client = get_client()
        workspaces = client.list_workspaces()
        return {
            "workspaces": [
                {
                    "id": ws["id"],
                    "name": ws["displayName"],
                    "type": ws.get("type", ""),
                    "capacity_id": ws.get("capacityId"),
                }
                for ws in workspaces
            ]
        }
    except AuthError as e:
        raise HTTPException(401, detail=str(e))
    except Exception as e:
        raise HTTPException(500, detail=str(e))


@app.get("/api/graph/{workspace_name:path}")
async def get_graph(
    workspace_name: str,
    refresh: bool = Query(False, description="Bypass cache and re-scan"),
):
    """
    Return the full schema + lineage graph for the named workspace.

    The response is a vis.js-compatible payload:
    {
      workspace: {...},
      nodes: [{id, label, type, color, shape, schema, ...}],
      edges: [{from, to, label, arrows, color}],
      legend: [...],
      summary: {...},
    }
    """
    # Cache check
    if not refresh and workspace_name in _graph_cache:
        data, cached_at = _graph_cache[workspace_name]
        if time.time() - cached_at < CACHE_TTL:
            return JSONResponse(content={**data, "cached": True, "cache_age_s": int(time.time() - cached_at)})

    try:
        client = get_client()
        discovery = get_discovery()

        # 1. Resolve workspace
        workspace = client.find_workspace(workspace_name)
        if workspace is None:
            raise HTTPException(
                404,
                detail=f"Workspace '{workspace_name}' not found. "
                       "Check the name or run /api/workspaces to list available workspaces.",
            )

        # 2. List all items
        items = client.list_items(workspace["id"])
        if not items:
            return JSONResponse(content={
                "workspace": {"id": workspace["id"], "name": workspace_name},
                "nodes": [],
                "edges": [],
                "legend": _builder._build_legend(),
                "summary": {"total_items": 0, "total_tables": 0, "by_type": {}},
                "cached": False,
            })

        # 3. Discover schemas in parallel
        schemas = discovery.discover_all(workspace["id"], items)

        # 4. Build graph
        graph = _builder.build(workspace, items, schemas)
        graph["cached"] = False

        # Cache result
        _graph_cache[workspace_name] = (graph, time.time())

        return JSONResponse(content=graph)

    except HTTPException:
        raise
    except AuthError as e:
        raise HTTPException(401, detail=str(e))
    except Exception as e:
        raise HTTPException(500, detail=f"Graph build failed: {e}")


@app.get("/api/item/{workspace_name}/{item_id}")
async def get_item_detail(workspace_name: str, item_id: str):
    """Return the detailed schema for a single item (bypasses cache)."""
    try:
        client = get_client()
        discovery = get_discovery()

        workspace = client.find_workspace(workspace_name)
        if workspace is None:
            raise HTTPException(404, detail=f"Workspace '{workspace_name}' not found")

        items = client.list_items(workspace["id"])
        item = next((i for i in items if i["id"] == item_id), None)
        if item is None:
            raise HTTPException(404, detail=f"Item '{item_id}' not found in workspace")

        schema = discovery.discover(workspace["id"], item)
        return {"item": item, "schema": schema}

    except HTTPException:
        raise
    except AuthError as e:
        raise HTTPException(401, detail=str(e))
    except Exception as e:
        raise HTTPException(500, detail=str(e))


# ─── Entry point ──────────────────────────────────────────────────────────────

if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", 8000))
    print(f"\n  Fabric Schema Visualizer")
    print(f"  ──────────────────────────────")
    print(f"  Open: http://localhost:{port}")
    print(f"  API:  http://localhost:{port}/api/status\n")
    uvicorn.run("main:app", host="0.0.0.0", port=port, reload=True)
