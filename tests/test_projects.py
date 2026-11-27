"""Proyectos: CRUD, mover/ordenar máquinas y validación de acciones."""
from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_project_crud_and_rename_keeps_machines():
    r = client.post("/api/projects", json={"name": "PTest", "color": "#112233", "description": "d"})
    assert r.status_code == 200
    assert client.post("/api/projects", json={"name": "PTest"}).status_code == 409
    client.put("/api/machines/kvm:pt-a/project-position", json={"project": "PTest"})
    r = client.patch("/api/projects/PTest", json={"name": "PTest2", "notes": "n"})
    assert r.status_code == 200 and r.json()["notes"] == "n"
    assert client.patch("/api/machines/kvm:pt-a", json={}).json()["module"] == "PTest2"
    r = client.delete("/api/projects/PTest2")
    assert r.json()["machines_unassigned"] == 1
    assert client.patch("/api/machines/kvm:pt-a", json={}).json()["module"] is None


def test_move_orders_machines():
    client.post("/api/projects", json={"name": "POrder"})
    for mid in ("kvm:o1", "kvm:o2", "kvm:o3"):
        client.put(f"/api/machines/{mid}/project-position", json={"project": "POrder"})
    r = client.put("/api/machines/kvm:o3/project-position", json={"project": "POrder", "before_id": "kvm:o1"})
    assert r.json()["order"] == ["kvm:o3", "kvm:o1", "kvm:o2"]
    r = client.put("/api/machines/kvm:o3/project-position", json={"project": "POrder", "before_id": "kvm:o2", "after": True})
    assert r.json()["order"] == ["kvm:o1", "kvm:o2", "kvm:o3"]
    assert client.put("/api/machines/kvm:o1/project-position", json={"project": "NoExiste"}).status_code == 404


def test_project_action_validation():
    client.post("/api/projects", json={"name": "PAct"})
    assert client.post("/api/projects/PAct/actions", json={"action": "explode", "confirmed": True}).status_code == 400
    assert client.post("/api/projects/PAct/actions", json={"action": "start"}).status_code == 400
    assert client.post("/api/projects/NoExiste/actions", json={"action": "start", "confirmed": True}).status_code == 404
    # sin máquinas reales asignadas (los backends del test no listan kvm:x)
    assert client.post("/api/projects/PAct/actions", json={"action": "start", "confirmed": True}).status_code == 400


def test_topology_shape():
    r = client.get("/api/topology")
    assert r.status_code == 200
    data = r.json()
    assert isinstance(data["networks"], list) and isinstance(data["edges"], list)
    ids = {n["id"] for n in data["networks"]}
    assert all(e["network"] in ids for e in data["edges"])
