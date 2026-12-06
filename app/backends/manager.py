"""Agrega los tres backends y fusiona los metadatos propios (módulo, notas…)."""
from __future__ import annotations

from typing import Any

from .. import config, db
from .base import Backend, BackendError, Machine
from .docker_be import DockerBackend
from .kvm import KvmBackend
from .lxc import LxcBackend
from .openstack_be import OpenStackBackend


class Manager:
    def __init__(self) -> None:
        self._backends: dict[str, Backend] = {}
        if "kvm" in config.ENABLED_BACKENDS:
            self._backends["kvm"] = KvmBackend()
        if "docker" in config.ENABLED_BACKENDS:
            self._backends["docker"] = DockerBackend()
        if "lxc" in config.ENABLED_BACKENDS:
            self._backends["lxc"] = LxcBackend()
        if "openstack" in config.ENABLED_BACKENDS:
            self._backends["openstack"] = OpenStackBackend()

    def backend(self, type_: str) -> Backend:
        be = self._backends.get(type_)
        if be is None:
            raise BackendError(f"Backend desconocido: {type_}")
        return be

    def available(self) -> dict[str, bool]:
        return {t: be.available() for t, be in self._backends.items()}

    def _enabled_available(self) -> list[Backend]:
        return [be for be in self._backends.values() if be.available()]

    def list_machines(self) -> list[dict[str, Any]]:
        meta = db.all_meta()
        out: list[dict[str, Any]] = []
        for be in self._enabled_available():
            try:
                machines = be.list_machines()
            except BackendError:
                continue
            for m in machines:
                d = m.to_dict()
                d.update(_default_meta())
                d.update(meta.get(m.id, {}))
                out.append(d)
        out.sort(key=lambda d: (d["type"], d["name"].lower()))
        return out

    def _split_id(self, machine_id: str) -> tuple[str, str]:
        type_, _, name = machine_id.partition(":")
        if not name:
            raise BackendError(f"Id de máquina no válido: {machine_id!r}")
        return type_, name

    def detail(self, machine_id: str) -> dict[str, Any]:
        type_, name = self._split_id(machine_id)
        data = self.backend(type_).detail(name)
        data.update(_default_meta())
        data.update(db.get_meta(machine_id))
        return data

    def action(self, machine_id: str, op: str) -> None:
        type_, name = self._split_id(machine_id)
        self.backend(type_).action(name, op)

    def delete_plan(self, machine_id: str) -> dict[str, Any]:
        type_, name = self._split_id(machine_id)
        return self.backend(type_).delete_plan(name)

    def delete_machine(self, machine_id: str) -> dict[str, Any]:
        type_, name = self._split_id(machine_id)
        plan = self.backend(type_).delete_machine(name)
        db.delete_meta(machine_id)
        return plan

    def users(self, machine_id: str) -> list[dict[str, str]]:
        type_, name = self._split_id(machine_id)
        return self.backend(type_).users(name)

    def console_command(self, machine_id: str) -> list[str]:
        type_, name = self._split_id(machine_id)
        return self.backend(type_).console_command(name)

    def resize_disk(self, machine_id: str, dev: str, new_bytes: int) -> None:
        type_, name = self._split_id(machine_id)
        self.backend(type_).resize_disk(name, dev, new_bytes)

    def storage_pools(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for be in self._enabled_available():
            try:
                out.extend(be.storage_pools())
            except (BackendError, NotImplementedError):
                continue
        return out

    def base_images(self) -> list[dict[str, Any]]:
        be = self._backends.get("kvm")
        if be is None or not be.available():
            return []
        try:
            return be.base_images()
        except (BackendError, NotImplementedError):
            return []

    def isos(self) -> list[dict[str, Any]]:
        be = self._backends.get("kvm")
        if be is None or not be.available():
            return []
        try:
            return be.isos()
        except (BackendError, NotImplementedError):
            return []

    def create_vm(self, spec: dict[str, Any]) -> str:
        return self.backend("kvm").create_vm(spec)

    def add_disk(self, machine_id: str, size_gib: float, pool: str | None, fmt: str) -> None:
        type_, name = self._split_id(machine_id)
        self.backend(type_).add_disk(name, size_gib, pool, fmt)

    def set_resources(self, machine_id: str, vcpus: int | None, memory_mib: int | None) -> None:
        type_, name = self._split_id(machine_id)
        self.backend(type_).set_resources(name, vcpus, memory_mib)

    def set_meta(self, machine_id: str, **fields: Any) -> dict[str, Any]:
        return db.set_meta(machine_id, **fields)

    def networks(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for be in self._enabled_available():
            try:
                out.extend(be.networks())
            except (BackendError, NotImplementedError):
                continue
        return out

    def topology(self) -> dict[str, Any]:
        """Redes (nodos) y conexiones máquina→red sacadas de la configuración.
        Un bridge que pertenece a una red conocida (p. ej. virbr0 = red «default»
        de libvirt, docker0 = «bridge» de Docker) se dibuja como esa red."""
        nodes: dict[str, dict[str, Any]] = {}
        by_bridge: dict[str, str] = {}
        for n in self.networks():
            nid = f"{n['backend']}:{n['name']}"
            nodes[nid] = {"id": nid, "backend": n["backend"], "name": n["name"], "kind": n.get("mode") or "red",
                          "cidr": n.get("cidr") or "—", "gateway": n.get("gateway") or "—",
                          "dhcp": n.get("dhcp") or "—", "bridge": n.get("bridge") or "",
                          "active": n.get("active"), "declared": False}
            if n.get("bridge") and n["bridge"] not in by_bridge:
                by_bridge[n["bridge"]] = nid
        edges: dict[tuple[str, str], dict[str, Any]] = {}
        for be in self._enabled_available():
            try:
                links = be.links()
            except (BackendError, NotImplementedError):
                continue
            for ln in links:
                if ln["kind"] == "network":
                    nid = f"{ln['backend']}:{ln['name']}"
                    if nid not in nodes:
                        nodes[nid] = {"id": nid, "backend": ln["backend"], "name": ln["name"],
                                      "kind": "red declarada", "cidr": "—", "gateway": "—", "dhcp": "—",
                                      "bridge": "", "active": None, "declared": True}
                else:
                    nid = by_bridge.get(ln["name"]) or f"host:{ln['name']}"
                    if nid not in nodes:
                        nodes[nid] = {"id": nid, "backend": "host", "name": ln["name"],
                                      "kind": "bridge del anfitrión" if ln["kind"] == "bridge" else "interfaz del anfitrión",
                                      "cidr": "—", "gateway": "—", "dhcp": "—", "bridge": ln["name"],
                                      "active": None, "declared": False}
                e = edges.setdefault((ln["machine"], nid), {"machine": ln["machine"], "network": nid, "interfaces": []})
                if ln.get("iface") and ln["iface"] not in e["interfaces"]:
                    e["interfaces"].append(ln["iface"])
        return {"networks": list(nodes.values()), "edges": list(edges.values())}

    def create_network(self, spec: dict[str, Any]) -> None:
        self.backend(spec.get("backend", "")).create_network(spec)

    def update_network(self, backend: str, name: str, spec: dict[str, Any]) -> None:
        self.backend(backend).update_network(name, spec)

    def delete_network(self, backend: str, name: str) -> None:
        self.backend(backend).delete_network(name)

    def network_action(self, backend: str, name: str, op: str) -> None:
        self.backend(backend).network_action(name, op)

    def attach_network(self, machine_id: str, network: str, model: str = "virtio") -> None:
        type_, name = self._split_id(machine_id)
        self.backend(type_).attach_network(name, network, model)

    def detach_network(self, machine_id: str, mac: str) -> None:
        type_, name = self._split_id(machine_id)
        self.backend(type_).detach_network(name, mac)


def _default_meta() -> dict[str, Any]:
    return {"module": None, "description": "", "notes": "", "tags": [], "position": 0}


manager = Manager()
