"""Proyectos: agrupan máquinas (KVM, Docker y LXC) y permiten operar sobre todas.

Un proyecto es solo organización: no crea aislamiento de red ni de permisos.
Guarda nombre, color, descripción y notas; cada máquina recuerda su proyecto y
su posición dentro de él, que fija el orden de encendido (y el inverso al apagar).
"""
from __future__ import annotations

import threading
import time
import uuid
from typing import Any

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from . import db
from .backends.base import BackendError
from .backends.manager import manager


class ProjectBody(BaseModel):
    name: str | None = None
    color: str | None = None
    description: str | None = None
    notes: str | None = None


class PositionBody(BaseModel):
    project: str | None = None
    before_id: str | None = None
    after: bool = False


class ProjectActionBody(BaseModel):
    action: str
    confirmed: bool = False


# Trabajos en curso/terminados (en memoria: se pierden al reiniciar Kontrol).
_jobs: dict[str, dict[str, Any]] = {}
_jobs_lock = threading.Lock()
_busy_projects: set[str] = set()

STOP_WAIT_S = 60      # cuánto esperamos a que una máquina se apague antes de seguir
START_WAIT_S = 30
POLL_S = 2


def _machines_of(project: str) -> list[dict[str, Any]]:
    rows = [m for m in manager.list_machines() if m.get("module") == project]
    rows.sort(key=lambda m: (m.get("position", 0), m["name"].lower()))
    return rows


def _state_of(machine_id: str) -> str:
    for m in manager.list_machines():
        if m["id"] == machine_id:
            return m["state"]
    return "unknown"


def _wait_state(machine_id: str, want: str, timeout: float) -> bool:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if _state_of(machine_id) == want:
            return True
        time.sleep(POLL_S)
    return _state_of(machine_id) == want


def _run_job(job: dict[str, Any]) -> None:
    op = job["action"]
    want = "run" if op == "start" else "stop"
    try:
        for item in job["results"]:
            item["state"] = "running"
            mid = item["id"]
            try:
                current = _state_of(mid)
                if current == want:
                    item.update(state="skipped", reason="Ya estaba encendida." if op == "start" else "Ya estaba apagada.")
                    continue
                if op == "start" and current == "pause":
                    manager.action(mid, "resume")
                else:
                    manager.action(mid, op)
                ok = _wait_state(mid, want, START_WAIT_S if op == "start" else STOP_WAIT_S)
                if ok:
                    item.update(state="done", reason="Encendida." if op == "start" else "Apagada.")
                else:
                    item.update(state="done", reason="Orden enviada; aún no ha cambiado de estado.")
            except (BackendError, NotImplementedError) as exc:
                item.update(state="failed", reason=str(exc) or "Este backend no permite esa acción.")
            except Exception as exc:  # pragma: no cover - errores inesperados del backend
                item.update(state="failed", reason=str(exc))
    finally:
        failed = sum(1 for r in job["results"] if r["state"] == "failed")
        job["state"] = "failed" if failed else "done"
        job["error"] = f"Falló en {failed} de {len(job['results'])} máquinas." if failed else None
        job["finished"] = time.time()
        with _jobs_lock:
            _busy_projects.discard(job["project"])


def register(app: FastAPI) -> None:
    @app.get("/api/projects")
    def list_projects() -> list:
        return db.list_modules()

    @app.post("/api/projects")
    def create_project(body: ProjectBody) -> dict:
        try:
            return db.create_module(body.name or "", body.color, body.description or "", body.notes or "")
        except db.ProjectError as exc:
            raise HTTPException(status_code=409, detail=str(exc))

    @app.patch("/api/projects/{name}")
    def edit_project(name: str, body: ProjectBody) -> dict:
        try:
            return db.update_module(name, new_name=body.name, color=body.color,
                                    description=body.description, notes=body.notes)
        except KeyError:
            raise HTTPException(status_code=404, detail="Proyecto no encontrado.")
        except db.ProjectError as exc:
            raise HTTPException(status_code=409, detail=str(exc))

    @app.delete("/api/projects/{name}")
    def delete_project(name: str) -> dict:
        if db.get_module(name) is None:
            raise HTTPException(status_code=404, detail="Proyecto no encontrado.")
        if name in _busy_projects:
            raise HTTPException(status_code=409, detail="Hay una operación en curso sobre este proyecto.")
        freed = db.delete_module(name)
        return {"removed": True, "machines_unassigned": freed, "infrastructure_preserved": True}

    @app.put("/api/machines/{machine_id}/project-position")
    def project_position(machine_id: str, body: PositionBody) -> dict:
        try:
            order = db.move_machine(machine_id, body.project, body.before_id, body.after)
        except KeyError:
            raise HTTPException(status_code=404, detail="El proyecto ya no existe.")
        return {"project": body.project or None, "order": order}

    @app.post("/api/projects/{name}/actions")
    def project_action(name: str, body: ProjectActionBody) -> dict:
        if body.action not in ("start", "stop"):
            raise HTTPException(status_code=400, detail="El proyecto solo permite encender o apagar sus máquinas.")
        if not body.confirmed:
            raise HTTPException(status_code=400, detail="Confirma la operación sobre el proyecto.")
        if db.get_module(name) is None:
            raise HTTPException(status_code=404, detail="Proyecto no encontrado.")
        rows = _machines_of(name)
        if not rows:
            raise HTTPException(status_code=400, detail="El proyecto no tiene máquinas asignadas.")
        if body.action == "stop":
            rows.reverse()
        with _jobs_lock:
            if name in _busy_projects:
                raise HTTPException(status_code=409, detail="Ya hay una operación en curso sobre este proyecto.")
            _busy_projects.add(name)
        job = {
            "id": uuid.uuid4().hex[:12],
            "project": name,
            "action": body.action,
            "state": "running",
            "started": time.time(),
            "finished": None,
            "error": None,
            "results": [{"id": m["id"], "name": m["name"], "type": m["type"], "state": "queued", "reason": ""} for m in rows],
        }
        _jobs[job["id"]] = job
        threading.Thread(target=_run_job, args=(job,), daemon=True).start()
        return job

    @app.get("/api/jobs")
    def list_jobs() -> list:
        return sorted(_jobs.values(), key=lambda j: j["started"], reverse=True)[:20]

    @app.get("/api/jobs/{job_id}")
    def get_job(job_id: str) -> dict:
        job = _jobs.get(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="Operación no encontrada.")
        return job
