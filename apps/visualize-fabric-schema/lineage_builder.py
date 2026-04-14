"""
Build a vis.js-compatible graph (nodes + edges) from workspace items and schemas.

Node colours and shapes are consistent with Fabric's workload palette.
Edges represent known data-flow directions inferred from:
  - DataPipeline source/sink activities
  - SemanticModel datasource connections
  - Notebook lakehouse references
"""

from typing import Any

# ─── Visual constants ─────────────────────────────────────────────────────────

ITEM_STYLES: dict[str, dict] = {
    "Lakehouse": {
        "color": {"background": "#1E7D4E", "border": "#14573A", "highlight": {"background": "#25A363", "border": "#1E7D4E"}},
        "shape": "database",
        "icon": "🏞️",
        "group": "storage",
    },
    "Warehouse": {
        "color": {"background": "#1565C0", "border": "#0D47A1", "highlight": {"background": "#1976D2", "border": "#1565C0"}},
        "shape": "box",
        "icon": "🏢",
        "group": "storage",
    },
    "KQLDatabase": {
        "color": {"background": "#C06000", "border": "#8C4500", "highlight": {"background": "#E07800", "border": "#C06000"}},
        "shape": "hexagon",
        "icon": "⏱️",
        "group": "realtime",
    },
    "SemanticModel": {
        "color": {"background": "#6A1B9A", "border": "#4A1070", "highlight": {"background": "#8E24AA", "border": "#6A1B9A"}},
        "shape": "diamond",
        "icon": "📊",
        "group": "analytics",
    },
    "DataPipeline": {
        "color": {"background": "#B71C1C", "border": "#7F1212", "highlight": {"background": "#D32F2F", "border": "#B71C1C"}},
        "shape": "triangle",
        "icon": "⚙️",
        "group": "orchestration",
    },
    "Notebook": {
        "color": {"background": "#006064", "border": "#004D40", "highlight": {"background": "#00838F", "border": "#006064"}},
        "shape": "ellipse",
        "icon": "📓",
        "group": "development",
    },
    "Report": {
        "color": {"background": "#AD1457", "border": "#880E4F", "highlight": {"background": "#D81B60", "border": "#AD1457"}},
        "shape": "star",
        "icon": "📈",
        "group": "analytics",
    },
    "SparkJobDefinition": {
        "color": {"background": "#BF360C", "border": "#8C2705", "highlight": {"background": "#E64A19", "border": "#BF360C"}},
        "shape": "ellipse",
        "icon": "⚡",
        "group": "development",
    },
    "Eventstream": {
        "color": {"background": "#E65100", "border": "#BF360C", "highlight": {"background": "#F57C00", "border": "#E65100"}},
        "shape": "triangle",
        "icon": "🌊",
        "group": "realtime",
    },
    "MLModel": {
        "color": {"background": "#4E342E", "border": "#3E2723", "highlight": {"background": "#6D4C41", "border": "#4E342E"}},
        "shape": "ellipse",
        "icon": "🤖",
        "group": "datascience",
    },
    "MLExperiment": {
        "color": {"background": "#546E7A", "border": "#37474F", "highlight": {"background": "#607D8B", "border": "#546E7A"}},
        "shape": "ellipse",
        "icon": "🧪",
        "group": "datascience",
    },
}

DEFAULT_STYLE: dict = {
    "color": {"background": "#424242", "border": "#212121", "highlight": {"background": "#616161", "border": "#424242"}},
    "shape": "ellipse",
    "icon": "📦",
    "group": "other",
}

EDGE_COLORS: dict[str, str] = {
    "Copy": "#EF9A9A",
    "Lakehouse": "#A5D6A7",
    "Warehouse": "#90CAF9",
    "KQLDatabase": "#FFCC80",
    "SemanticModel": "#CE93D8",
    "OneLake": "#80CBC4",
    "SQL": "#81D4FA",
    "default": "#9E9E9E",
}


class LineageBuilder:
    def build(
        self,
        workspace: dict,
        items: list[dict],
        schemas: dict[str, dict],
    ) -> dict:
        """Return full graph payload suitable for vis.js Network."""
        nodes = self._build_nodes(items, schemas)
        edges = self._build_edges(items, schemas)

        return {
            "workspace": {
                "id": workspace["id"],
                "name": workspace["displayName"],
                "capacity_id": workspace.get("capacityId"),
            },
            "nodes": nodes,
            "edges": edges,
            "legend": self._build_legend(),
            "summary": self._build_summary(items, schemas),
        }

    # ─── Nodes ────────────────────────────────────────────────────────────────

    def _build_nodes(self, items: list[dict], schemas: dict[str, dict]) -> list[dict]:
        nodes = []
        for item in items:
            item_id = item["id"]
            item_type = item.get("type", "Unknown")
            schema = schemas.get(item_id, {})
            style = ITEM_STYLES.get(item_type, DEFAULT_STYLE)

            tables = schema.get("tables", [])
            table_count = len(tables)
            activities = schema.get("activities", [])

            # Label: name + type tag + table count
            label_lines = [item["displayName"]]
            if table_count:
                label_lines.append(f"{table_count} table{'s' if table_count != 1 else ''}")
            elif activities:
                label_lines.append(f"{len(activities)} activit{'ies' if len(activities) != 1 else 'y'}")

            tooltip = self._build_tooltip(item, schema)

            nodes.append({
                "id": item_id,
                "label": "\n".join(label_lines),
                "title": tooltip,
                "type": item_type,
                "displayName": item["displayName"],
                "group": style["group"],
                "color": style["color"],
                "shape": style["shape"],
                "font": {"color": "#FFFFFF", "size": 13, "face": "Segoe UI, sans-serif"},
                "borderWidth": 2,
                "shadow": True,
                # Payload for the detail panel (not rendered by vis.js)
                "schema": schema,
                "tables": [t["name"] for t in tables],
                "properties": schema.get("properties", {}),
            })
        return nodes

    def _build_tooltip(self, item: dict, schema: dict) -> str:
        item_type = item.get("type", "Unknown")
        lines = [
            f"<b>{item['displayName']}</b>",
            f"Type: {item_type}",
            f"ID: {item['id'][:8]}…",
        ]
        tables = schema.get("tables", [])
        if tables:
            names = ", ".join(t["name"] for t in tables[:5])
            suffix = f"…+{len(tables) - 5}" if len(tables) > 5 else ""
            lines.append(f"Tables: {names}{suffix}")
        props = schema.get("properties", {})
        if props.get("connection_string"):
            lines.append(f"Endpoint: {props['connection_string'][:40]}…")
        if props.get("query_service_uri"):
            lines.append(f"KQL URI: {props['query_service_uri'][:40]}…")
        return "<br>".join(lines)

    # ─── Edges ────────────────────────────────────────────────────────────────

    def _build_edges(self, items: list[dict], schemas: dict[str, dict]) -> list[dict]:
        edges: list[dict] = []
        seen: set[tuple] = set()

        # Build lookup maps
        name_to_id: dict[str, str] = {i["displayName"]: i["id"] for i in items}
        # Also try SQL endpoint / connection string → item id
        conn_to_id: dict[str, str] = {}
        for item in items:
            schema = schemas.get(item["id"], {})
            props = schema.get("properties", {})
            for key in ("sql_connection_string", "connection_string", "query_service_uri"):
                val = props.get(key, "")
                if val:
                    conn_to_id[val.lower()] = item["id"]
            # Also index table names → item id for fuzzy matching
            for t in schema.get("tables", []):
                tname = t.get("name", "").lower()
                if tname:
                    conn_to_id.setdefault(tname, item["id"])

        for item in items:
            item_id = item["id"]
            item_type = item.get("type", "Unknown")
            schema = schemas.get(item_id, {})

            for conn in schema.get("connections", []):
                conn_name = conn.get("name", "")
                conn_type = conn.get("connection_type", "default")
                direction = conn.get("direction", "in")

                target_id = (
                    name_to_id.get(conn_name)
                    or conn_to_id.get(conn_name.lower())
                )
                if not target_id or target_id == item_id:
                    continue

                if direction == "in":
                    edge_key = (target_id, item_id, conn_type)
                    from_id, to_id = target_id, item_id
                else:
                    edge_key = (item_id, target_id, conn_type)
                    from_id, to_id = item_id, target_id

                if edge_key in seen:
                    continue
                seen.add(edge_key)

                edges.append(self._make_edge(from_id, to_id, conn_type))

            # SemanticModel: infer connection from datasource server/database match
            if item_type == "SemanticModel":
                for conn in schema.get("connections", []):
                    server = conn.get("server", "").lower()
                    database = conn.get("database", "").lower()
                    for other in items:
                        if other["id"] == item_id:
                            continue
                        other_schema = schemas.get(other["id"], {})
                        other_props = other_schema.get("properties", {})
                        other_conn = other_props.get("connection_string", "").lower()
                        if server and server in other_conn:
                            edge_key = (other["id"], item_id, "SemanticModel")
                            if edge_key not in seen:
                                seen.add(edge_key)
                                edges.append(self._make_edge(other["id"], item_id, "SemanticModel"))
                            break

        return edges

    def _make_edge(self, from_id: str, to_id: str, conn_type: str) -> dict:
        color = EDGE_COLORS.get(conn_type, EDGE_COLORS["default"])
        return {
            "from": from_id,
            "to": to_id,
            "arrows": {"to": {"enabled": True, "scaleFactor": 0.8}},
            "color": {"color": color, "highlight": "#FFFFFF"},
            "label": conn_type,
            "font": {"size": 10, "color": "#CCCCCC", "strokeWidth": 0},
            "smooth": {"type": "curvedCW", "roundness": 0.2},
            "width": 2,
        }

    # ─── Legend & Summary ─────────────────────────────────────────────────────

    def _build_legend(self) -> list[dict]:
        return [
            {
                "type": t,
                "color": v["color"]["background"],
                "shape": v["shape"],
                "icon": v["icon"],
                "group": v["group"],
            }
            for t, v in ITEM_STYLES.items()
        ]

    def _build_summary(self, items: list[dict], schemas: dict[str, dict]) -> dict:
        by_type: dict[str, int] = {}
        total_tables = 0
        for item in items:
            t = item.get("type", "Unknown")
            by_type[t] = by_type.get(t, 0) + 1
            schema = schemas.get(item["id"], {})
            total_tables += len(schema.get("tables", []))

        return {
            "total_items": len(items),
            "total_tables": total_tables,
            "by_type": by_type,
        }
