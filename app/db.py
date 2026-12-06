"""Almacén SQLite de metadatos propios de Kontrol.

Guarda lo que los backends (KVM/Docker/LXC) no tienen de forma uniforme:
módulo/asignatura, descripción, notas en Markdown y etiquetas de cada máquina.
La clave es el id estable de la máquina: ``<tipo>:<nombre>`` (p. ej. ``kvm:proxy``).
"""
from __future__ import annotations

import json
import sqlite3
import threading
from typing import Any

from . import config

_lock = threading.Lock()
_conn: sqlite3.Connection | None = None


def _connect() -> sqlite3.Connection:
    global _conn
    if _conn is None:
        _conn = sqlite3.connect(config.DB_PATH, check_same_thread=False)
        _conn.row_factory = sqlite3.Row
        _conn.execute(
            """
            CREATE TABLE IF NOT EXISTS machine_meta (
                id          TEXT PRIMARY KEY,
                module      TEXT,
                description TEXT,
                notes       TEXT,
                tags        TEXT
            )
            """
        )
        _conn.execute(
            """
            CREATE TABLE IF NOT EXISTS modules (
                name  TEXT PRIMARY KEY,
                color TEXT
            )
            """
        )
        _migrate(_conn)
        _conn.commit()
        _seed_modules()
    return _conn


def _migrate(conn: sqlite3.Connection) -> None:
    """Añade columnas nuevas a bases de datos creadas con versiones anteriores."""
    def cols(table: str) -> set[str]:
        return {r["name"] for r in conn.execute(f"PRAGMA table_info({table})")}
    if "position" not in cols("machine_meta"):
        conn.execute("ALTER TABLE machine_meta ADD COLUMN position INTEGER DEFAULT 0")
    have = cols("modules")
    for col in ("description", "notes"):
        if col not in have:
            conn.execute(f"ALTER TABLE modules ADD COLUMN {col} TEXT DEFAULT ''")
    if "sort" not in have:
        conn.execute("ALTER TABLE modules ADD COLUMN sort INTEGER DEFAULT 0")


def _seed_modules() -> None:
    assert _conn is not None
    cur = _conn.execute("SELECT COUNT(*) AS n FROM modules")
    if cur.fetchone()["n"] == 0:
        defaults = [
            ("SRI", "#2d7ff0"),
            ("SAD", "#0d9488"),
            ("ASO", "#8a5bf7"),
            ("IV", "#0ea5e9"),
            ("Implantación", "#d97706"),
            ("Bases de datos", "#c67a06"),
        ]
        _conn.executemany("INSERT INTO modules (name, color) VALUES (?, ?)", defaults)
        _conn.commit()


def _row_to_meta(row: sqlite3.Row | None) -> dict[str, Any]:
    if row is None:
        return {"module": None, "description": "", "notes": "", "tags": [], "position": 0}
    return {
        "module": row["module"],
        "position": row["position"] or 0,
        "description": row["description"] or "",
        "notes": row["notes"] or "",
        "tags": json.loads(row["tags"]) if row["tags"] else [],
    }


def get_meta(machine_id: str) -> dict[str, Any]:
    with _lock:
        conn = _connect()
        row = conn.execute(
            "SELECT * FROM machine_meta WHERE id = ?", (machine_id,)
        ).fetchone()
    return _row_to_meta(row)


def delete_meta(machine_id: str) -> None:
    """Olvida proyecto, descripción, notas y etiquetas de una máquina borrada."""
    with _lock:
        conn = _connect()
        conn.execute("DELETE FROM machine_meta WHERE id = ?", (machine_id,))
        conn.commit()


def all_meta() -> dict[str, dict[str, Any]]:
    with _lock:
        conn = _connect()
        rows = conn.execute("SELECT * FROM machine_meta").fetchall()
    return {row["id"]: _row_to_meta(row) for row in rows}


def set_meta(machine_id: str, **fields: Any) -> dict[str, Any]:
    """Actualiza (upsert) solo los campos indicados: module, description, notes, tags."""
    allowed = {"module", "description", "notes", "tags"}
    with _lock:
        conn = _connect()
        current = _row_to_meta(
            conn.execute(
                "SELECT * FROM machine_meta WHERE id = ?", (machine_id,)
            ).fetchone()
        )
        old_module = current["module"]
        for key, value in fields.items():
            if key in allowed:
                current[key] = value
        if "module" in fields:
            current["module"] = current["module"] or None
            if current["module"] != old_module:
                current["position"] = _next_position(conn, current["module"])
        conn.execute(
            """
            INSERT INTO machine_meta (id, module, description, notes, tags, position)
            VALUES (:id, :module, :description, :notes, :tags, :position)
            ON CONFLICT(id) DO UPDATE SET
                module=:module, description=:description, notes=:notes, tags=:tags,
                position=:position
            """,
            {
                "id": machine_id,
                "position": current["position"],
                "module": current["module"],
                "description": current["description"],
                "notes": current["notes"],
                "tags": json.dumps(current["tags"], ensure_ascii=False),
            },
        )
        conn.commit()
    return current


def _next_position(conn: sqlite3.Connection, module: str | None) -> int:
    row = conn.execute(
        "SELECT MAX(position) AS p FROM machine_meta WHERE module IS ?", (module,)
    ).fetchone()
    return (row["p"] if row and row["p"] is not None else -1) + 1


def _project_dict(r: sqlite3.Row) -> dict[str, Any]:
    return {
        "name": r["name"],
        "color": r["color"],
        "description": r["description"] or "",
        "notes": r["notes"] or "",
    }


def list_modules() -> list[dict[str, Any]]:
    with _lock:
        conn = _connect()
        rows = conn.execute("SELECT * FROM modules ORDER BY sort, name COLLATE NOCASE").fetchall()
    return [_project_dict(r) for r in rows]


def get_module(name: str) -> dict[str, Any] | None:
    with _lock:
        conn = _connect()
        row = conn.execute("SELECT * FROM modules WHERE name = ?", (name,)).fetchone()
    return _project_dict(row) if row else None


class ProjectError(ValueError):
    pass


def create_module(name: str, color: str | None = None, description: str = "", notes: str = "") -> dict[str, Any]:
    name = (name or "").strip()
    if not name or len(name) > 100:
        raise ProjectError("Escribe un nombre de proyecto de hasta 100 caracteres.")
    with _lock:
        conn = _connect()
        if conn.execute("SELECT 1 FROM modules WHERE name = ?", (name,)).fetchone():
            raise ProjectError("Ya existe un proyecto con ese nombre.")
        conn.execute(
            "INSERT INTO modules (name, color, description, notes) VALUES (?, ?, ?, ?)",
            (name, color, description or "", notes or ""),
        )
        conn.commit()
    return get_module(name)  # type: ignore[return-value]


def update_module(name: str, **fields: Any) -> dict[str, Any]:
    """Edita un proyecto. Si cambia el nombre, las máquinas asignadas lo siguen."""
    with _lock:
        conn = _connect()
        row = conn.execute("SELECT * FROM modules WHERE name = ?", (name,)).fetchone()
        if row is None:
            raise KeyError(name)
        cur = _project_dict(row)
        for key in ("color", "description", "notes"):
            if fields.get(key) is not None:
                cur[key] = fields[key]
        new_name = (fields.get("new_name") or name).strip()
        if not new_name or len(new_name) > 100:
            raise ProjectError("Escribe un nombre de proyecto de hasta 100 caracteres.")
        if new_name != name and conn.execute("SELECT 1 FROM modules WHERE name = ?", (new_name,)).fetchone():
            raise ProjectError("Ya existe un proyecto con ese nombre.")
        conn.execute(
            "UPDATE modules SET name = ?, color = ?, description = ?, notes = ? WHERE name = ?",
            (new_name, cur["color"], cur["description"], cur["notes"], name),
        )
        if new_name != name:
            conn.execute("UPDATE machine_meta SET module = ? WHERE module = ?", (new_name, name))
        conn.commit()
    cur["name"] = new_name
    return cur


def upsert_module(name: str, color: str | None = None) -> None:
    with _lock:
        conn = _connect()
        conn.execute(
            "INSERT INTO modules (name, color) VALUES (?, ?) "
            "ON CONFLICT(name) DO UPDATE SET color=excluded.color",
            (name, color),
        )
        conn.commit()


def delete_module(name: str) -> int:
    """Borra el proyecto y deja sus máquinas «sin proyecto» (no toca la infraestructura).
    Devuelve cuántas máquinas quedaron sin proyecto."""
    with _lock:
        conn = _connect()
        cur = conn.execute("UPDATE machine_meta SET module = NULL WHERE module = ?", (name,))
        conn.execute("DELETE FROM modules WHERE name = ?", (name,))
        conn.commit()
    return cur.rowcount


def move_machine(machine_id: str, module: str | None, before_id: str | None = None, after: bool = False) -> list[str]:
    """Coloca la máquina en ``module`` (None = sin proyecto), delante o detrás de
    ``before_id``; sin ``before_id`` va al final. Devuelve el orden resultante."""
    module = module or None
    with _lock:
        conn = _connect()
        if module is not None and not conn.execute("SELECT 1 FROM modules WHERE name = ?", (module,)).fetchone():
            raise KeyError(module)
        conn.execute(
            "INSERT INTO machine_meta (id, module, description, notes, tags, position) "
            "VALUES (?, ?, '', '', '[]', 0) ON CONFLICT(id) DO UPDATE SET module = excluded.module",
            (machine_id, module),
        )
        ids = [r["id"] for r in conn.execute(
            "SELECT id FROM machine_meta WHERE module IS ? AND id != ? ORDER BY position, id",
            (module, machine_id),
        )]
        if before_id and before_id in ids:
            i = ids.index(before_id) + (1 if after else 0)
            ids.insert(i, machine_id)
        else:
            ids.append(machine_id)
        conn.executemany(
            "UPDATE machine_meta SET position = ? WHERE id = ?",
            [(i, mid) for i, mid in enumerate(ids)],
        )
        conn.commit()
    return ids
