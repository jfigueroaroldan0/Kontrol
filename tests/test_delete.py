"""Borrado de máquinas: confirmación por nombre, solo apagadas y plan de KVM (todo simulado)."""
from fastapi.testclient import TestClient

from app import main
from app.backends import kvm as kvm_mod
from app.backends.base import BackendError

client = TestClient(main.app)


class FakeManager:
    def __init__(self, running=False):
        self.running, self.deleted = running, []

    def delete_plan(self, mid):
        return {"name": mid.split(":")[1], "running": self.running, "delete": [], "keep": [], "snapshots": 0}

    def delete_machine(self, mid):
        if self.running:
            raise BackendError("Apaga la máquina antes de borrarla")
        self.deleted.append(mid)
        return {"ok": True, "errors": []}


def test_borrar_exige_el_nombre_exacto(monkeypatch):
    fm = FakeManager()
    monkeypatch.setattr(main, "manager", fm)
    assert client.delete("/api/machines/kvm:web").status_code == 400
    assert client.delete("/api/machines/kvm:web?confirm=Web").status_code == 400
    assert fm.deleted == []
    assert client.delete("/api/machines/kvm:web?confirm=web").status_code == 200
    assert fm.deleted == ["kvm:web"]


def test_no_borra_maquinas_encendidas(monkeypatch):
    monkeypatch.setattr(main, "manager", FakeManager(running=True))
    r = client.delete("/api/machines/docker:bd?confirm=bd")
    assert r.status_code == 409 and "Apaga" in r.json()["detail"]


class Dom:
    def __init__(self, name, disks, active=False):
        self._n, self._d, self._a = name, disks, active

    def name(self): return self._n
    def isActive(self): return self._a
    def snapshotNum(self, f): return 2

    def XMLDesc(self, f):
        devs = "".join(
            f"<disk device='{dev}'><source file='{p}'/><target dev='vd{i}'/>{'<readonly/>' if ro else ''}</disk>"
            for i, (p, dev, ro) in enumerate(self._d))
        return f"<domain><devices>{devs}</devices></domain>"


class Conn:
    backing = {"/img/a.qcow2": "/img/base.qcow2", "/img/b.qcow2": "/img/a2.qcow2"}

    def __init__(self, doms): self.doms = doms
    def listAllDomains(self): return self.doms

    def storageVolLookupByPath(self, p):
        b = self.backing.get(p)
        xml = f"<volume><backingStore><path>{b}</path></backingStore></volume>" if b else "<volume/>"
        return type("V", (), {"XMLDesc": lambda self, f: xml})()


def test_plan_kvm_conserva_isos_bases_y_discos_ajenos():
    me = Dom("web", [("/img/a.qcow2", "disk", False), ("/iso/debian.iso", "cdrom", True),
                     ("/img/datos.qcow2", "disk", False), ("/img/a2.qcow2", "disk", False)])
    other = Dom("bd", [("/img/datos.qcow2", "disk", False), ("/img/b.qcow2", "disk", False)])
    plan = kvm_mod.KvmBackend._delete_plan(kvm_mod.KvmBackend.__new__(kvm_mod.KvmBackend), Conn([me, other]), me)
    assert [d["path"] for d in plan["delete"]] == ["/img/a.qcow2"]
    kept = {k["path"]: k["why"] for k in plan["keep"]}
    assert "/iso/debian.iso" in kept and "/img/base.qcow2" in kept
    assert kept["/img/datos.qcow2"] == "lo usa otra máquina"
    assert kept["/img/a2.qcow2"] == "lo usa otra máquina"       # es la base del disco de otra VM
    assert plan["snapshots"] == 2 and plan["running"] is False
