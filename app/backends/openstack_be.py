"""Backend de OpenStack (openstacksdk).

Las instancias del proyecto aparecen en la lista de máquinas como tipo
``openstack`` y, además, este módulo ofrece las operaciones de la nube
(redes, routers, grupos de seguridad, IPs flotantes, volúmenes, pares de
claves, imágenes y sabores) que usa la API ``/api/openstack``.

La nube se elige con ``KONTROL_OS_CLOUD`` (nombre en clouds.yaml); por defecto
la primera de ``~/.config/openstack/clouds.yaml``.
"""
from __future__ import annotations

import base64
import threading
import time
from typing import Any

from .. import config
from .base import PAUSE, RUN, STOP, UNKNOWN, Backend, BackendError, Machine

try:  # openstacksdk es opcional: sin él, el backend simplemente no está disponible
    import openstack  # type: ignore
    from openstack import exceptions as os_exc  # type: ignore
except Exception:  # pragma: no cover - depende del sistema
    openstack = None  # type: ignore
    os_exc = None  # type: ignore

_STATES = {"ACTIVE": RUN, "SHUTOFF": STOP, "PAUSED": PAUSE, "SUSPENDED": PAUSE}
_LIST_TTL = 10       # segundos que se reutiliza la lista de instancias
_FAIL_TTL = 60       # tras un fallo de conexión no se reintenta hasta pasado este tiempo


def _friendly(exc: Exception) -> str:
    msg = str(exc) or exc.__class__.__name__
    low = msg.lower()
    if "403" in low and ("identity" in low or "forbidden" in low):
        return ("No se puede conectar con OpenStack (HTTP 403): la nube solo admite conexiones "
                "desde la red del instituto o la VPN.")
    if any(w in low for w in ("timed out", "timeout", "connection", "name or service", "unreachable")):
        return "No se puede conectar con OpenStack: ¿hay conexión con la nube (o la VPN del instituto)?"
    if "401" in low or "unauthorized" in low:
        return "OpenStack rechaza las credenciales de clouds.yaml (HTTP 401)."
    return msg


def _gib(mib: Any) -> str:
    try:
        return f"{float(mib) / 1024:.1f} GiB"
    except (TypeError, ValueError):
        return "—"


class OpenStackBackend(Backend):
    type = "openstack"

    def __init__(self, cloud: str | None = None) -> None:
        self.cloud = cloud or config.OS_CLOUD
        self._conn = None
        self._lock = threading.RLock()
        self._cache: tuple[float, list[Machine]] | None = None
        self._fail: tuple[float, str] | None = None

    # ---- conexión --------------------------------------------------------
    def available(self) -> bool:
        return openstack is not None and bool(self.cloud)

    def _connection(self):
        if not self.available():
            raise BackendError("OpenStack no está configurado (falta openstacksdk o clouds.yaml).")
        if self._conn is None:
            self._conn = openstack.connect(cloud=self.cloud, api_timeout=config.OS_TIMEOUT)
        return self._conn

    def call(self, fn, *args, **kwargs):
        """Ejecuta ``fn(conn, ...)`` traduciendo los errores del SDK a BackendError."""
        with self._lock:
            try:
                return fn(self._connection(), *args, **kwargs)
            except BackendError:
                raise
            except Exception as exc:  # SDKException, keystoneauth, red…
                # descarta la conexión: si se creó sin red (p. ej. antes de levantar la VPN)
                # el siguiente intento debe empezar de cero
                self._conn = None
                raise BackendError(_friendly(exc)) from exc

    def status(self, force: bool = False) -> dict[str, Any]:
        if not self.available():
            return {"configured": False, "connected": False, "cloud": self.cloud,
                    "error": "OpenStack no está configurado (falta openstacksdk o clouds.yaml)."}
        if force:
            self._fail = None
            self._conn = None
        if self._fail and time.time() - self._fail[0] < _FAIL_TTL:
            return {"configured": True, "connected": False, "cloud": self.cloud, "error": self._fail[1]}

        def info(c):
            auth = (c.config.config or {}).get("auth", {})
            return {"project": auth.get("project_name") or c.current_project_id,
                    "user": auth.get("username"), "region": c.config.region_name,
                    "auth_url": auth.get("auth_url")}
        try:
            data = self.call(info)
            # fuerza la autenticación para saber de verdad si hay conexión
            self.call(lambda c: c.authorize())
        except BackendError as exc:
            self._fail = (time.time(), str(exc))
            return {"configured": True, "connected": False, "cloud": self.cloud, "error": str(exc)}
        self._fail = None
        return {"configured": True, "connected": True, "cloud": self.cloud, **data}

    def invalidate(self) -> None:
        self._cache = None

    # ---- máquinas (instancias) ------------------------------------------
    @staticmethod
    def _flavor(s) -> dict[str, Any]:
        f = s.flavor or {}
        if hasattr(f, "to_dict"):
            f = f.to_dict()
        return {"name": f.get("original_name") or f.get("name") or f.get("id") or "—",
                "vcpus": f.get("vcpus"), "ram": f.get("ram"), "disk": f.get("disk")}

    @staticmethod
    def _addresses(s) -> list[dict[str, Any]]:
        out = []
        for net, addrs in (s.addresses or {}).items():
            for a in addrs:
                out.append({"network": net, "ip": a.get("addr", ""), "mac": a.get("OS-EXT-IPS-MAC:mac_addr", ""),
                            "kind": a.get("OS-EXT-IPS:type", "fixed")})
        return out

    def _to_machine(self, s) -> Machine:
        fl = self._flavor(s)
        addrs = self._addresses(s)
        fixed = [a["ip"] for a in addrs if a["kind"] == "fixed" and a["ip"]]
        floating = [a["ip"] for a in addrs if a["kind"] == "floating" and a["ip"]]
        ip = (floating or fixed or ["—"])[0]
        return Machine(type="openstack", name=s.name, state=_STATES.get(s.status, UNKNOWN),
                       vcpus=str(fl["vcpus"]) if fl["vcpus"] else "—",
                       memory=_gib(fl["ram"]) if fl["ram"] else "—",
                       ip=ip, ref=fl["name"], uuid=s.id)

    def list_machines(self) -> list[Machine]:
        now = time.time()
        if self._cache and now - self._cache[0] < _LIST_TTL:
            return self._cache[1]
        if self._fail and now - self._fail[0] < _FAIL_TTL:
            raise BackendError(self._fail[1])
        try:
            servers = self.call(lambda c: list(c.compute.servers(details=True)))
        except BackendError as exc:
            self._fail = (now, str(exc))
            raise
        self._fail = None
        machines = [self._to_machine(s) for s in servers]
        self._cache = (now, machines)
        return machines

    def _server(self, c, name_or_id: str):
        s = c.compute.find_server(name_or_id, ignore_missing=True)
        if s is None:
            raise BackendError(f"No existe la instancia {name_or_id!r}")
        return c.compute.get_server(s.id)

    def detail(self, name: str) -> dict[str, Any]:
        def get(c):
            s = self._server(c, name)
            vols = []
            for att in c.compute.volume_attachments(s):
                try:
                    v = c.block_storage.get_volume(att.volume_id)
                    vols.append({"dev": (att.device or "").replace("/dev/", ""), "device": "disk",
                                 "format": "volumen", "source": v.name or v.id,
                                 "capacity": f"{v.size} GiB", "volume_id": v.id})
                except Exception:
                    vols.append({"dev": (att.device or "").replace("/dev/", ""), "device": "disk",
                                 "source": att.volume_id, "capacity": "—", "volume_id": att.volume_id})
            image = "—"
            img = s.image or {}
            if hasattr(img, "to_dict"):
                img = img.to_dict()
            if img.get("id"):
                im = c.image.find_image(img["id"], ignore_missing=True)
                image = im.name if im else img["id"]
            elif vols:
                image = "arranque desde volumen"
            return s, vols, image
        s, vols, image = self.call(get)
        m = self._to_machine(s)
        d = m.to_dict()
        fl = self._flavor(s)
        d.update({
            "server_id": s.id, "os_status": s.status, "flavor": fl["name"],
            "flavor_disk": fl["disk"], "image": image, "key_name": s.key_name or "—",
            "security_groups": sorted({g.get("name", "") for g in (s.security_groups or [])}),
            "nics": self._addresses(s), "disks": vols,
            "created": s.created_at, "availability_zone": s.availability_zone,
        })
        return d

    def action(self, name: str, op: str) -> None:
        def do(c):
            s = self._server(c, name)
            if op == "start":
                c.compute.start_server(s)
            elif op in ("stop", "forceoff"):
                c.compute.stop_server(s)
            elif op == "reboot":
                c.compute.reboot_server(s, "SOFT")
            elif op == "pause":
                c.compute.pause_server(s)
            elif op == "resume":
                if s.status == "SUSPENDED":
                    c.compute.resume_server(s)
                else:
                    c.compute.unpause_server(s)
            elif op == "hardreboot":
                c.compute.reboot_server(s, "HARD")
            else:
                raise BackendError(f"Operación no válida: {op}")
        self.call(do)
        self.invalidate()

    def links(self) -> list[dict[str, Any]]:
        if self._fail and time.time() - self._fail[0] < _FAIL_TTL:
            return []
        try:
            servers = self.call(lambda c: list(c.compute.servers(details=True)))
        except BackendError as exc:
            self._fail = (time.time(), str(exc))
            return []
        out = []
        for s in servers:
            for net in (s.addresses or {}):
                out.append({"machine": f"openstack:{s.name}", "kind": "network", "backend": "openstack",
                            "name": net, "iface": net})
        return out

    # ---- instancias: crear, borrar, consola ----------------------------
    def create_server(self, spec: dict[str, Any]) -> str:
        def do(c):
            kwargs: dict[str, Any] = {"name": spec["name"], "flavor_id": spec["flavor"],
                                      "networks": [{"uuid": n} for n in spec.get("networks") or []]}
            if spec.get("key_name"):
                kwargs["key_name"] = spec["key_name"]
            if spec.get("security_groups"):
                kwargs["security_groups"] = [{"name": g} for g in spec["security_groups"]]
            if spec.get("user_data"):
                kwargs["user_data"] = base64.b64encode(spec["user_data"].encode()).decode()
            if spec.get("volume_size"):
                kwargs["block_device_mapping"] = [{
                    "boot_index": 0, "uuid": spec["image"], "source_type": "image",
                    "destination_type": "volume", "volume_size": int(spec["volume_size"]),
                    "delete_on_termination": bool(spec.get("delete_volume", True)),
                }]
            else:
                kwargs["image_id"] = spec["image"]
            return c.compute.create_server(**kwargs).id
        sid = self.call(do)
        self.invalidate()
        return sid

    def delete_server(self, name: str) -> None:
        self.call(lambda c: c.compute.delete_server(self._server(c, name)))
        self.invalidate()

    def delete_plan(self, name: str) -> dict[str, Any]:
        def do(c):
            sv = self._server(c, name)
            vols = [v.get("id", "")[:8] for v in (getattr(sv, "attached_volumes", None) or [])]
            return {"name": sv.name, "type": "openstack", "running": sv.status not in ("SHUTOFF", "ERROR"),
                    "delete": [{"path": sv.name, "dev": "instancia"}],
                    "keep": [{"path": v, "dev": "", "why": "volumen (se conserva salvo que se creara para borrarse con ella)"} for v in vols],
                    "snapshots": 0}
        return self.call(do)

    def delete_machine(self, name: str) -> dict[str, Any]:
        plan = self.delete_plan(name)
        if plan["running"]:
            raise BackendError("Apaga la instancia antes de borrarla")
        self.delete_server(name)
        plan["errors"] = []
        return plan

    def console_url(self, name: str) -> str:
        def do(c):
            s = self._server(c, name)
            try:
                return c.compute.create_server_remote_console(s, protocol="vnc", type="novnc").url
            except Exception:
                return c.compute.get_server_console_url(s, "novnc")["url"]
        return self.call(do)

    def console_log(self, name: str, lines: int = 200) -> str:
        def do(c):
            out = c.compute.get_server_console_output(self._server(c, name), length=lines)
            return out.get("output", "") if isinstance(out, dict) else str(out)
        return self.call(do)

    def server_secgroup(self, name: str, group: str, add: bool) -> None:
        def do(c):
            s = self._server(c, name)
            sg = c.network.find_security_group(group, ignore_missing=False)
            if add:
                c.compute.add_security_group_to_server(s, sg)
            else:
                c.compute.remove_security_group_from_server(s, sg)
        self.call(do)

    # ---- catálogo -------------------------------------------------------
    def flavors(self) -> list[dict[str, Any]]:
        fl = self.call(lambda c: list(c.compute.flavors(details=True)))
        return sorted(({"id": f.id, "name": f.name, "vcpus": f.vcpus, "ram": f.ram, "disk": f.disk} for f in fl),
                      key=lambda f: (f["vcpus"] or 0, f["ram"] or 0))

    def images(self) -> list[dict[str, Any]]:
        ims = self.call(lambda c: list(c.image.images()))
        return sorted(({"id": i.id, "name": i.name or i.id, "status": i.status, "size": i.size,
                        "min_disk": i.min_disk, "visibility": i.visibility,
                        "os": (i.properties or {}).get("os_distro") if hasattr(i, "properties") else None,
                        "created": i.created_at} for i in ims), key=lambda i: i["name"].lower())

    def overview(self) -> dict[str, Any]:
        def do(c):
            lim = c.compute.get_limits().absolute
            out = {
                "instances": [lim.instances_used, lim.instances],
                "cores": [lim.total_cores_used, lim.total_cores],
                "ram_mib": [lim.total_ram_used, lim.total_ram],
            }
            try:
                q = c.network.get_quota(c.current_project_id, details=True)
                for key, attr in (("floating_ips", "floating_ips"), ("networks", "networks"),
                                  ("routers", "routers"), ("security_groups", "security_groups")):
                    v = getattr(q, attr, None) or {}
                    out[key] = [v.get("used"), v.get("limit")]
            except Exception:
                pass
            try:
                bl = c.block_storage.get_limits().absolute
                out["volumes"] = [bl.total_volumes_used, bl.max_total_volumes]
                out["volume_gib"] = [bl.total_gigabytes_used, bl.max_total_volume_gigabytes]
            except Exception:
                pass
            return out
        return self.call(do)

    # ---- pares de claves -----------------------------------------------
    def keypairs(self) -> list[dict[str, Any]]:
        kps = self.call(lambda c: list(c.compute.keypairs()))
        return [{"name": k.name, "fingerprint": k.fingerprint, "type": getattr(k, "type", None) or "ssh"} for k in kps]

    def create_keypair(self, name: str, public_key: str) -> None:
        self.call(lambda c: c.compute.create_keypair(name=name, public_key=public_key.strip()))

    def delete_keypair(self, name: str) -> None:
        self.call(lambda c: c.compute.delete_keypair(name, ignore_missing=False))

    # ---- redes y subredes ----------------------------------------------
    def os_networks(self) -> list[dict[str, Any]]:
        def do(c):
            subnets = {s.id: s for s in c.network.subnets()}
            nets = []
            for n in c.network.networks():
                subs = [subnets[i] for i in (n.subnet_ids or []) if i in subnets]
                nets.append({
                    "id": n.id, "name": n.name or n.id, "status": n.status, "shared": n.is_shared,
                    "external": n.is_router_external, "mine": n.project_id == c.current_project_id,
                    "subnets": [{"id": s.id, "name": s.name, "cidr": s.cidr, "gateway": s.gateway_ip,
                                 "dhcp": s.is_dhcp_enabled, "dns": list(s.dns_nameservers or [])} for s in subs],
                })
            return sorted(nets, key=lambda n: (not n["mine"], n["external"], n["name"].lower()))
        return self.call(do)

    def create_os_network(self, spec: dict[str, Any]) -> None:
        def do(c):
            net = c.network.create_network(name=spec["name"])
            if spec.get("cidr"):
                kw: dict[str, Any] = {"network_id": net.id, "name": spec.get("subnet_name") or f"{spec['name']}-subred",
                                      "ip_version": 4, "cidr": spec["cidr"], "is_dhcp_enabled": bool(spec.get("dhcp", True))}
                if spec.get("no_gateway"):
                    kw["gateway_ip"] = None
                elif spec.get("gateway"):
                    kw["gateway_ip"] = spec["gateway"]
                if spec.get("dns"):
                    kw["dns_nameservers"] = spec["dns"]
                c.network.create_subnet(**kw)
        self.call(do)

    def delete_os_network(self, net_id: str) -> None:
        self.call(lambda c: c.network.delete_network(net_id, ignore_missing=False))

    def external_networks(self) -> list[dict[str, Any]]:
        nets = self.call(lambda c: list(c.network.networks(is_router_external=True)))
        return [{"id": n.id, "name": n.name or n.id} for n in nets]

    # ---- routers --------------------------------------------------------
    def routers(self) -> list[dict[str, Any]]:
        def do(c):
            netnames = {n.id: n.name for n in c.network.networks()}
            subnets = {s.id: s for s in c.network.subnets()}
            out = []
            for r in c.network.routers():
                gw = r.external_gateway_info or {}
                ifaces = []
                for p in c.network.ports(device_id=r.id):
                    if p.device_owner != "network:router_interface":
                        continue
                    for ip in p.fixed_ips or []:
                        s = subnets.get(ip.get("subnet_id"))
                        ifaces.append({"subnet_id": ip.get("subnet_id"), "ip": ip.get("ip_address"),
                                       "subnet": s.name if s else ip.get("subnet_id"),
                                       "cidr": s.cidr if s else "", "network": netnames.get(p.network_id, p.network_id)})
                out.append({
                    "id": r.id, "name": r.name or r.id, "status": r.status,
                    "gateway": netnames.get(gw.get("network_id"), gw.get("network_id")) if gw else None,
                    "gateway_ips": [x.get("ip_address") for x in gw.get("external_fixed_ips") or []] if gw else [],
                    "interfaces": ifaces,
                })
            return out
        return self.call(do)

    def create_router(self, name: str, external_network: str | None) -> None:
        def do(c):
            kw: dict[str, Any] = {"name": name}
            if external_network:
                kw["external_gateway_info"] = {"network_id": external_network}
            c.network.create_router(**kw)
        self.call(do)

    def delete_router(self, router_id: str) -> None:
        def do(c):
            r = c.network.get_router(router_id)
            for p in c.network.ports(device_id=r.id):
                if p.device_owner == "network:router_interface":
                    for ip in p.fixed_ips or []:
                        c.network.remove_interface_from_router(r, subnet_id=ip.get("subnet_id"))
            c.network.delete_router(r)
        self.call(do)

    def router_gateway(self, router_id: str, external_network: str | None) -> None:
        def do(c):
            r = c.network.get_router(router_id)
            c.network.update_router(r, external_gateway_info={"network_id": external_network} if external_network else {})
        self.call(do)

    def router_interface(self, router_id: str, subnet_id: str, add: bool) -> None:
        def do(c):
            r = c.network.get_router(router_id)
            if add:
                c.network.add_interface_to_router(r, subnet_id=subnet_id)
            else:
                c.network.remove_interface_from_router(r, subnet_id=subnet_id)
        self.call(do)

    # ---- grupos de seguridad -------------------------------------------
    def security_groups(self) -> list[dict[str, Any]]:
        def do(c):
            groups = list(c.network.security_groups(project_id=c.current_project_id))
            names = {g.id: g.name for g in groups}
            out = []
            for g in groups:
                rules = []
                for r in g.security_group_rules or []:
                    rules.append({"id": r.get("id"), "direction": r.get("direction"), "ethertype": r.get("ethertype"),
                                  "protocol": r.get("protocol"), "port_min": r.get("port_range_min"),
                                  "port_max": r.get("port_range_max"), "remote_ip": r.get("remote_ip_prefix"),
                                  "remote_group": names.get(r.get("remote_group_id"), r.get("remote_group_id"))})
                rules.sort(key=lambda r: (r["direction"], r["ethertype"] or "", r["protocol"] or "", r["port_min"] or 0))
                out.append({"id": g.id, "name": g.name, "description": g.description or "", "rules": rules})
            return sorted(out, key=lambda g: (g["name"] != "default", g["name"].lower()))
        return self.call(do)

    def create_security_group(self, name: str, description: str = "") -> None:
        self.call(lambda c: c.network.create_security_group(name=name, description=description))

    def delete_security_group(self, sg_id: str) -> None:
        self.call(lambda c: c.network.delete_security_group(sg_id, ignore_missing=False))

    def create_rule(self, sg_id: str, spec: dict[str, Any]) -> None:
        def do(c):
            kw: dict[str, Any] = {"security_group_id": sg_id, "direction": spec.get("direction") or "ingress",
                                  "ethertype": spec.get("ethertype") or "IPv4"}
            proto = spec.get("protocol")
            if proto and proto != "any":
                kw["protocol"] = proto
            if proto in ("tcp", "udp") and spec.get("port_min"):
                kw["port_range_min"] = int(spec["port_min"])
                kw["port_range_max"] = int(spec.get("port_max") or spec["port_min"])
            if spec.get("remote_ip"):
                kw["remote_ip_prefix"] = spec["remote_ip"]
            c.network.create_security_group_rule(**kw)
        self.call(do)

    def delete_rule(self, rule_id: str) -> None:
        self.call(lambda c: c.network.delete_security_group_rule(rule_id, ignore_missing=False))

    # ---- IPs flotantes ---------------------------------------------------
    def floating_ips(self) -> list[dict[str, Any]]:
        def do(c):
            netnames = {n.id: n.name for n in c.network.networks(is_router_external=True)}
            ports = {}
            servers = {s.id: s.name for s in c.compute.servers()}
            out = []
            for ip in c.network.ips(project_id=c.current_project_id):
                server = None
                if ip.port_id:
                    if ip.port_id not in ports:
                        p = c.network.get_port(ip.port_id)
                        ports[ip.port_id] = servers.get(p.device_id)
                    server = ports[ip.port_id]
                out.append({"id": ip.id, "ip": ip.floating_ip_address, "fixed_ip": ip.fixed_ip_address,
                            "status": ip.status, "pool": netnames.get(ip.floating_network_id, ip.floating_network_id),
                            "server": server})
            return sorted(out, key=lambda x: x["ip"] or "")
        return self.call(do)

    def allocate_ip(self, network_id: str | None) -> str:
        def do(c):
            net = network_id
            if not net:
                ext = list(c.network.networks(is_router_external=True))
                if not ext:
                    raise BackendError("No hay ninguna red externa para sacar IPs flotantes.")
                net = ext[0].id
            return c.network.create_ip(floating_network_id=net).floating_ip_address
        return self.call(do)

    def associate_ip(self, ip_id: str, server: str) -> None:
        def do(c):
            s = self._server(c, server)
            ports = list(c.network.ports(device_id=s.id))
            if not ports:
                raise BackendError("La instancia no tiene ningún puerto de red.")
            c.network.update_ip(ip_id, port_id=ports[0].id)
        self.call(do)
        self.invalidate()

    def disassociate_ip(self, ip_id: str) -> None:
        self.call(lambda c: c.network.update_ip(ip_id, port_id=None))
        self.invalidate()

    def release_ip(self, ip_id: str) -> None:
        self.call(lambda c: c.network.delete_ip(ip_id, ignore_missing=False))
        self.invalidate()

    # ---- volúmenes -------------------------------------------------------
    def volumes(self) -> list[dict[str, Any]]:
        def do(c):
            servers = {s.id: s.name for s in c.compute.servers()}
            out = []
            for v in c.block_storage.volumes(details=True):
                att = v.attachments or []
                out.append({"id": v.id, "name": v.name or v.id[:8], "size": v.size, "status": v.status,
                            "bootable": str(v.is_bootable).lower() == "true", "type": v.volume_type,
                            "attached": [{"server": servers.get(a.get("server_id"), a.get("server_id")),
                                          "device": a.get("device")} for a in att],
                            "created": v.created_at})
            return sorted(out, key=lambda x: x["name"].lower())
        return self.call(do)

    def create_volume(self, name: str, size: int, image: str | None = None) -> None:
        def do(c):
            kw: dict[str, Any] = {"name": name, "size": int(size)}
            if image:
                kw["image_id"] = image
            c.block_storage.create_volume(**kw)
        self.call(do)

    def delete_volume(self, vol_id: str) -> None:
        self.call(lambda c: c.block_storage.delete_volume(vol_id, ignore_missing=False))

    def extend_volume(self, vol_id: str, size: int) -> None:
        self.call(lambda c: c.block_storage.extend_volume(vol_id, int(size)))

    def attach_volume(self, vol_id: str, server: str) -> None:
        self.call(lambda c: c.compute.create_volume_attachment(self._server(c, server), volume=vol_id))

    def detach_volume(self, vol_id: str) -> None:
        def do(c):
            v = c.block_storage.get_volume(vol_id)
            for a in v.attachments or []:
                c.compute.delete_volume_attachment(a.get("server_id"), vol_id)
        self.call(do)
