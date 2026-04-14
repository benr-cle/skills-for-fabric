"""
Per-item-type schema extraction.

Each handler returns a standardised schema dict:
{
  "type": str,
  "tables": [{"name": str, "type": str, "columns": [{"name": str, "dataType": str}]}],
  "connections": [{"name": str, "direction": "in"|"out", "connection_type": str}],
  "properties": dict,   # type-specific metadata
}
"""

import base64
import json
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Optional

from fabric_client import FabricClient


class SchemaDiscovery:
    def __init__(self, client: FabricClient):
        self.client = client

    # ─── Parallel discovery ───────────────────────────────────────────────────

    def discover_all(
        self, workspace_id: str, items: list[dict], max_workers: int = 8
    ) -> dict[str, dict]:
        """Discover schemas for all items in parallel. Returns {item_id: schema}."""
        results: dict[str, dict] = {}

        def fetch(item: dict) -> tuple[str, dict]:
            try:
                schema = self.discover(workspace_id, item)
            except Exception as exc:
                schema = {
                    "type": item.get("type", "Unknown"),
                    "tables": [],
                    "connections": [],
                    "properties": {},
                    "error": str(exc),
                }
            return item["id"], schema

        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            futures = {pool.submit(fetch, item): item for item in items}
            for future in as_completed(futures):
                item_id, schema = future.result()
                results[item_id] = schema

        return results

    # ─── Per-type dispatch ────────────────────────────────────────────────────

    def discover(self, workspace_id: str, item: dict) -> dict:
        handlers = {
            "Lakehouse": self._lakehouse,
            "Warehouse": self._warehouse,
            "KQLDatabase": self._kql_database,
            "SemanticModel": self._semantic_model,
            "DataPipeline": self._data_pipeline,
            "Notebook": self._notebook,
        }
        handler = handlers.get(item.get("type", ""))
        if handler:
            return handler(workspace_id, item)
        return {
            "type": item.get("type", "Unknown"),
            "tables": [],
            "connections": [],
            "properties": {},
        }

    # ─── Lakehouse ────────────────────────────────────────────────────────────

    def _lakehouse(self, workspace_id: str, item: dict) -> dict:
        info = self.client.get_lakehouse_info(workspace_id, item["id"])
        raw_tables = self.client.get_lakehouse_tables(workspace_id, item["id"])

        tables = []
        for t in raw_tables:
            tables.append({
                "name": t.get("name", ""),
                "type": t.get("type", "Managed"),
                "format": t.get("format", "Delta"),
                "location": t.get("location", ""),
                "columns": [],  # Column-level detail requires Spark query
            })

        props = info.get("properties", {})
        sql_ep = props.get("sqlEndpointProperties", {})

        return {
            "type": "Lakehouse",
            "tables": tables,
            "connections": [],
            "properties": {
                "sql_connection_string": sql_ep.get("connectionString", ""),
                "provisioning_status": sql_ep.get("provisioningStatus", ""),
                "onelake_path": f"onelake:///{workspace_id}/{item['id']}",
            },
        }

    # ─── Warehouse ────────────────────────────────────────────────────────────

    def _warehouse(self, workspace_id: str, item: dict) -> dict:
        info = self.client.get_warehouse_info(workspace_id, item["id"])
        props = info.get("properties", {})

        return {
            "type": "Warehouse",
            "tables": [],  # Schema requires ODBC/sqlcmd connection
            "connections": [],
            "properties": {
                "connection_string": props.get("connectionString", ""),
                "collation": props.get("collation", ""),
            },
        }

    # ─── KQL Database ─────────────────────────────────────────────────────────

    def _kql_database(self, workspace_id: str, item: dict) -> dict:
        info = self.client.get_kql_database_info(workspace_id, item["id"])
        props = info.get("properties", {})

        return {
            "type": "KQLDatabase",
            "tables": [],  # Requires KQL query endpoint
            "connections": [],
            "properties": {
                "query_service_uri": props.get("queryServiceUri", ""),
                "ingestion_service_uri": props.get("ingestionServiceUri", ""),
                "database_type": props.get("databaseType", "ReadWrite"),
            },
        }

    # ─── Semantic Model ───────────────────────────────────────────────────────

    def _semantic_model(self, workspace_id: str, item: dict) -> dict:
        raw_tables = self.client.get_semantic_model_tables(workspace_id, item["id"])
        datasources = self.client.get_semantic_model_datasources(workspace_id, item["id"])

        tables = []
        for t in raw_tables:
            cols = [
                {"name": c.get("name", ""), "dataType": c.get("dataType", "")}
                for c in t.get("columns", [])
            ]
            measures = [
                {"name": m.get("name", ""), "expression": m.get("expression", "")}
                for m in t.get("measures", [])
            ]
            tables.append({
                "name": t.get("name", ""),
                "type": "Table",
                "columns": cols,
                "measures": measures,
            })

        # Build inbound connections from datasources
        connections = []
        for ds in datasources:
            conn_details = ds.get("connectionDetails", {})
            server = conn_details.get("server", "") or conn_details.get("url", "")
            database = conn_details.get("database", "")
            ds_type = ds.get("datasourceType", "")
            if server or database:
                connections.append({
                    "name": database or server,
                    "direction": "in",
                    "connection_type": ds_type,
                    "server": server,
                    "database": database,
                })

        return {
            "type": "SemanticModel",
            "tables": tables,
            "connections": connections,
            "properties": {},
        }

    # ─── Data Pipeline ────────────────────────────────────────────────────────

    def _data_pipeline(self, workspace_id: str, item: dict) -> dict:
        definition = self.client.get_item_definition(workspace_id, item["id"], "DataPipeline")
        activities = []
        connections = []

        if definition:
            pipeline_json = self._decode_pipeline_definition(definition)
            if pipeline_json:
                for act in pipeline_json.get("activities", []):
                    act_type = act.get("type", "")
                    act_name = act.get("name", "")
                    type_props = act.get("typeProperties", {})

                    activity_info: dict = {"name": act_name, "type": act_type}

                    if act_type == "Copy":
                        src = type_props.get("source", {})
                        sink = type_props.get("sink", {})
                        activity_info["source"] = src
                        activity_info["sink"] = sink

                        # Try to extract readable connection names
                        src_conn = self._extract_connection_name(src, "source")
                        sink_conn = self._extract_connection_name(sink, "sink")
                        if src_conn:
                            connections.append({"name": src_conn, "direction": "in", "connection_type": "Copy"})
                        if sink_conn:
                            connections.append({"name": sink_conn, "direction": "out", "connection_type": "Copy"})

                    elif act_type in ("ForEach", "Until", "If"):
                        # Recurse into nested activities (simplified)
                        inner = (
                            type_props.get("activities", [])
                            or type_props.get("ifTrueActivities", [])
                            or type_props.get("ifFalseActivities", [])
                        )
                        for inner_act in inner:
                            activities.append({
                                "name": inner_act.get("name", ""),
                                "type": inner_act.get("type", ""),
                                "parent": act_name,
                            })

                    activities.append(activity_info)

        return {
            "type": "DataPipeline",
            "tables": [],
            "connections": connections,
            "activities": activities,
            "properties": {},
        }

    def _decode_pipeline_definition(self, definition: dict) -> Optional[dict]:
        """Decode base64 pipeline definition parts into a JSON object."""
        try:
            parts = definition.get("definition", {}).get("parts", [])
            for part in parts:
                path = part.get("path", "")
                if path.endswith("pipeline-content.json") or path == "DataPipeline.json":
                    payload = part.get("payload", "")
                    if payload:
                        return json.loads(base64.b64decode(payload).decode("utf-8"))
        except Exception:
            pass
        return None

    def _extract_connection_name(self, endpoint: dict, role: str) -> str:
        """Extract a human-readable name from a pipeline source/sink endpoint."""
        # Fabric-specific keys
        for key in ("datasetObjectName", "lakehouseName", "warehouseName",
                    "tableName", "entityName", "objectName", "schema"):
            val = endpoint.get(key)
            if val:
                return str(val)
        # Fallback to type
        src_type = endpoint.get("type", "")
        return src_type if src_type else ""

    # ─── Notebook ─────────────────────────────────────────────────────────────

    def _notebook(self, workspace_id: str, item: dict) -> dict:
        definition = self.client.get_item_definition(workspace_id, item["id"], "Notebook")
        connections = []

        if definition:
            source_code = self._extract_notebook_source(definition)
            connections = self._infer_notebook_connections(source_code)

        return {
            "type": "Notebook",
            "tables": [],
            "connections": connections,
            "properties": {},
        }

    def _extract_notebook_source(self, definition: dict) -> str:
        """Concatenate all source cells from a notebook definition."""
        try:
            parts = definition.get("definition", {}).get("parts", [])
            for part in parts:
                path = part.get("path", "")
                if path.endswith(".ipynb") or path == "notebook-content.py":
                    payload = part.get("payload", "")
                    if payload:
                        content = json.loads(base64.b64decode(payload).decode("utf-8"))
                        cells = content.get("cells", [])
                        lines = []
                        for cell in cells:
                            src = cell.get("source", [])
                            lines.extend(src if isinstance(src, list) else [src])
                        return "\n".join(lines)
        except Exception:
            pass
        return ""

    def _infer_notebook_connections(self, source: str) -> list[dict]:
        """Heuristically detect lakehouse/warehouse references in notebook code."""
        import re
        connections = []
        seen: set[str] = set()

        # mssparkutils.lakehouse references: mssparkutils.lakehouse.get("name")
        for m in re.finditer(r'mssparkutils\.lakehouse\.\w+\(["\']([^"\']+)["\']', source):
            name = m.group(1)
            if name not in seen:
                seen.add(name)
                connections.append({"name": name, "direction": "in", "connection_type": "Lakehouse"})

        # spark.read / spark.write references with lakehouse paths
        for m in re.finditer(r'["\']abfss://[^@]+@onelake\.dfs\.fabric\.microsoft\.com/([^/"\']+)', source):
            name = m.group(1)
            if name not in seen:
                seen.add(name)
                connections.append({"name": name, "direction": "in", "connection_type": "OneLake"})

        # USE DATABASE or FROM table references in SQL cells
        for m in re.finditer(r'(?i)(?:use\s+database|from|join)\s+[`"\[]?(\w+)[`"\]]?', source):
            name = m.group(1)
            if name not in seen and name.lower() not in ("select", "where", "on", "set"):
                seen.add(name)
                connections.append({"name": name, "direction": "in", "connection_type": "SQL"})

        return connections
