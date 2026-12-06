"""API de OpenStack: /api/openstack/…  (instancias, redes, routers, grupos de
seguridad, IPs flotantes, volúmenes, pares de claves, imágenes y sabores)."""
from __future__ import annotations

from typing import Any, Callable

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from .backends.base import BackendError
from .backends.manager import manager

router = APIRouter(prefix="/api/openstack", tags=["openstack"])


def _be():
    try:
        return manager.backend("openstack")
    except BackendError:
        raise HTTPException(status_code=503, detail="El backend de OpenStack está desactivado (KONTROL_BACKENDS).")


def _run(fn: Callable[..., Any], *args: Any, status: int = 409, **kwargs: Any) -> Any:
    try:
        return fn(*args, **kwargs)
    except BackendError as exc:
        raise HTTPException(status_code=status, detail=str(exc))


def _id(machine: str) -> str:
    """Acepta «openstack:nombre» o «nombre»."""
    return machine.split(":", 1)[1] if machine.startswith("openstack:") else machine


# ---- cuerpos ---------------------------------------------------------------
class ServerBody(BaseModel):
    name: str
    image: str
    flavor: str
    networks: list[str] = []
    key_name: str | None = None
    security_groups: list[str] = []
    user_data: str | None = None
    volume_size: int | None = None      # >0 = arrancar desde un volumen nuevo de ese tamaño
    delete_volume: bool = True
    count: int = 1


class NameBody(BaseModel):
    name: str


class KeypairBody(BaseModel):
    name: str
    public_key: str


class NetworkBody(BaseModel):
    name: str
    cidr: str | None = None
    gateway: str | None = None
    no_gateway: bool = False
    dhcp: bool = True
    dns: list[str] = []


class RouterBody(BaseModel):
    name: str
    external_network: str | None = None


class GatewayBody(BaseModel):
    external_network: str | None = None


class InterfaceBody(BaseModel):
    subnet_id: str


class SecGroupBody(BaseModel):
    name: str
    description: str = ""


class RuleBody(BaseModel):
    direction: str = "ingress"
    ethertype: str = "IPv4"
    protocol: str | None = "tcp"
    port_min: int | None = None
    port_max: int | None = None
    remote_ip: str | None = "0.0.0.0/0"


class AllocateBody(BaseModel):
    network_id: str | None = None


class AssociateBody(BaseModel):
    server: str


class VolumeBody(BaseModel):
    name: str
    size: int
    image: str | None = None


class ExtendBody(BaseModel):
    size: int


class ServerSgBody(BaseModel):
    group: str
    add: bool = True


# ---- estado y catálogo ------------------------------------------------------
@router.get("/status")
def status(force: bool = False) -> dict:
    return _be().status(force=force)


@router.get("/overview")
def overview() -> dict:
    return _run(_be().overview, status=502)


@router.get("/flavors")
def flavors() -> list:
    return _run(_be().flavors, status=502)


@router.get("/images")
def images() -> list:
    return _run(_be().images, status=502)


# ---- instancias -------------------------------------------------------------
@router.post("/servers")
def create_server(body: ServerBody) -> dict:
    be = _be()
    spec = body.model_dump()
    count = max(1, min(body.count, 10))
    ids = []
    for i in range(count):
        s = dict(spec)
        if count > 1:
            s["name"] = f"{body.name}-{i + 1}"
        ids.append(_run(be.create_server, s))
    return {"ok": True, "ids": ids}


@router.delete("/servers/{machine}")
def delete_server(machine: str) -> dict:
    _run(_be().delete_server, _id(machine))
    return {"ok": True}


@router.get("/servers/{machine}/console")
def console(machine: str) -> dict:
    return {"url": _run(_be().console_url, _id(machine))}


@router.get("/servers/{machine}/log")
def console_log(machine: str, lines: int = 200) -> dict:
    return {"log": _run(_be().console_log, _id(machine), max(20, min(lines, 2000)))}


@router.post("/servers/{machine}/hardreboot")
def hard_reboot(machine: str) -> dict:
    _run(_be().action, _id(machine), "hardreboot")
    return {"ok": True}


@router.post("/servers/{machine}/security-groups")
def server_secgroup(machine: str, body: ServerSgBody) -> dict:
    _run(_be().server_secgroup, _id(machine), body.group, body.add)
    return {"ok": True}


# ---- pares de claves ----------------------------------------------------------
@router.get("/keypairs")
def keypairs() -> list:
    return _run(_be().keypairs, status=502)


@router.post("/keypairs")
def create_keypair(body: KeypairBody) -> dict:
    _run(_be().create_keypair, body.name, body.public_key)
    return {"ok": True}


@router.delete("/keypairs/{name}")
def delete_keypair(name: str) -> dict:
    _run(_be().delete_keypair, name)
    return {"ok": True}


# ---- redes ----------------------------------------------------------------
@router.get("/networks")
def networks() -> list:
    return _run(_be().os_networks, status=502)


@router.get("/external-networks")
def external_networks() -> list:
    return _run(_be().external_networks, status=502)


@router.post("/networks")
def create_network(body: NetworkBody) -> dict:
    _run(_be().create_os_network, body.model_dump())
    return {"ok": True}


@router.delete("/networks/{net_id}")
def delete_network(net_id: str) -> dict:
    _run(_be().delete_os_network, net_id)
    return {"ok": True}


# ---- routers ----------------------------------------------------------------
@router.get("/routers")
def routers() -> list:
    return _run(_be().routers, status=502)


@router.post("/routers")
def create_router(body: RouterBody) -> dict:
    _run(_be().create_router, body.name, body.external_network)
    return {"ok": True}


@router.delete("/routers/{router_id}")
def delete_router(router_id: str) -> dict:
    _run(_be().delete_router, router_id)
    return {"ok": True}


@router.post("/routers/{router_id}/gateway")
def router_gateway(router_id: str, body: GatewayBody) -> dict:
    _run(_be().router_gateway, router_id, body.external_network)
    return {"ok": True}


@router.post("/routers/{router_id}/interfaces")
def add_interface(router_id: str, body: InterfaceBody) -> dict:
    _run(_be().router_interface, router_id, body.subnet_id, True)
    return {"ok": True}


@router.delete("/routers/{router_id}/interfaces/{subnet_id}")
def remove_interface(router_id: str, subnet_id: str) -> dict:
    _run(_be().router_interface, router_id, subnet_id, False)
    return {"ok": True}


# ---- grupos de seguridad ------------------------------------------------------
@router.get("/security-groups")
def security_groups() -> list:
    return _run(_be().security_groups, status=502)


@router.post("/security-groups")
def create_security_group(body: SecGroupBody) -> dict:
    _run(_be().create_security_group, body.name, body.description)
    return {"ok": True}


@router.delete("/security-groups/{sg_id}")
def delete_security_group(sg_id: str) -> dict:
    _run(_be().delete_security_group, sg_id)
    return {"ok": True}


@router.post("/security-groups/{sg_id}/rules")
def create_rule(sg_id: str, body: RuleBody) -> dict:
    if body.direction not in ("ingress", "egress") or body.ethertype not in ("IPv4", "IPv6"):
        raise HTTPException(status_code=400, detail="Dirección o tipo de IP no válidos")
    _run(_be().create_rule, sg_id, body.model_dump())
    return {"ok": True}


@router.delete("/rules/{rule_id}")
def delete_rule(rule_id: str) -> dict:
    _run(_be().delete_rule, rule_id)
    return {"ok": True}


# ---- IPs flotantes --------------------------------------------------------------
@router.get("/floating-ips")
def floating_ips() -> list:
    return _run(_be().floating_ips, status=502)


@router.post("/floating-ips")
def allocate_ip(body: AllocateBody) -> dict:
    return {"ok": True, "ip": _run(_be().allocate_ip, body.network_id)}


@router.post("/floating-ips/{ip_id}/associate")
def associate_ip(ip_id: str, body: AssociateBody) -> dict:
    _run(_be().associate_ip, ip_id, _id(body.server))
    return {"ok": True}


@router.post("/floating-ips/{ip_id}/disassociate")
def disassociate_ip(ip_id: str) -> dict:
    _run(_be().disassociate_ip, ip_id)
    return {"ok": True}


@router.delete("/floating-ips/{ip_id}")
def release_ip(ip_id: str) -> dict:
    _run(_be().release_ip, ip_id)
    return {"ok": True}


# ---- volúmenes ------------------------------------------------------------------
@router.get("/volumes")
def volumes() -> list:
    return _run(_be().volumes, status=502)


@router.post("/volumes")
def create_volume(body: VolumeBody) -> dict:
    if body.size < 1:
        raise HTTPException(status_code=400, detail="El tamaño mínimo es 1 GiB")
    _run(_be().create_volume, body.name, body.size, body.image)
    return {"ok": True}


@router.delete("/volumes/{vol_id}")
def delete_volume(vol_id: str) -> dict:
    _run(_be().delete_volume, vol_id)
    return {"ok": True}


@router.post("/volumes/{vol_id}/extend")
def extend_volume(vol_id: str, body: ExtendBody) -> dict:
    _run(_be().extend_volume, vol_id, body.size)
    return {"ok": True}


@router.post("/volumes/{vol_id}/attach")
def attach_volume(vol_id: str, body: AssociateBody) -> dict:
    _run(_be().attach_volume, vol_id, _id(body.server))
    return {"ok": True}


@router.post("/volumes/{vol_id}/detach")
def detach_volume(vol_id: str) -> dict:
    _run(_be().detach_volume, vol_id)
    return {"ok": True}
