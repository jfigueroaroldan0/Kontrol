"""Backend de OpenStack con una conexión simulada (sin red)."""
from types import SimpleNamespace as NS

import pytest

from app.backends import openstack_be
from app.backends.base import BackendError
from app.backends.openstack_be import OpenStackBackend


def _server(name, status="ACTIVE", ip="10.0.0.5", fip=None):
    addrs = [{"addr": ip, "OS-EXT-IPS:type": "fixed", "OS-EXT-IPS-MAC:mac_addr": "fa:16:3e:00:00:01"}]
    if fip:
        addrs.append({"addr": fip, "OS-EXT-IPS:type": "floating"})
    return NS(id=f"id-{name}", name=name, status=status, addresses={"red-interna": addrs},
              flavor={"original_name": "m1.small", "vcpus": 1, "ram": 2048, "disk": 20})


class FakeCompute:
    def __init__(self):
        self.calls = []
        self.servers_ = [_server("web", fip="172.22.200.10"), _server("bd", status="SHUTOFF")]

    def servers(self, details=True):
        return list(self.servers_)

    def find_server(self, name, ignore_missing=True):
        return next((s for s in self.servers_ if s.name == name), None)

    def get_server(self, sid):
        return next(s for s in self.servers_ if s.id == sid)

    def start_server(self, s):
        self.calls.append(("start", s.name))

    def stop_server(self, s):
        self.calls.append(("stop", s.name))

    def create_server(self, **kw):
        self.calls.append(("create", kw))
        return NS(id="nuevo")


class FakeNetwork:
    def __init__(self):
        self.calls = []

    def create_security_group_rule(self, **kw):
        self.calls.append(("rule", kw))


@pytest.fixture
def be(monkeypatch):
    b = OpenStackBackend(cloud="prueba")
    conn = NS(compute=FakeCompute(), network=FakeNetwork(), current_project_id="p1")
    monkeypatch.setattr(openstack_be, "openstack", object())   # «hay SDK»
    b._conn = conn
    return b


def test_instancias_como_maquinas(be):
    ms = {m.name: m for m in be.list_machines()}
    assert ms["web"].state == "run" and ms["bd"].state == "stop"
    assert ms["web"].ip == "172.22.200.10"       # la flotante tiene preferencia
    assert ms["web"].vcpus == "1" and ms["web"].memory == "2.0 GiB"
    assert ms["web"].id == "openstack:web" and ms["web"].ref == "m1.small"


def test_acciones(be):
    be.action("bd", "start")
    be.action("web", "forceoff")
    assert be._conn.compute.calls == [("start", "bd"), ("stop", "web")]
    with pytest.raises(BackendError):
        be.action("no-existe", "start")


def test_crear_desde_volumen(be):
    be.create_server({"name": "x", "image": "img", "flavor": "f", "networks": ["n1"],
                      "security_groups": ["default"], "user_data": "#cloud-config\n", "volume_size": 15})
    kw = be._conn.compute.calls[-1][1]
    assert "image_id" not in kw
    bdm = kw["block_device_mapping"][0]
    assert bdm["volume_size"] == 15 and bdm["uuid"] == "img" and bdm["destination_type"] == "volume"
    assert kw["networks"] == [{"uuid": "n1"}] and kw["security_groups"] == [{"name": "default"}]


def test_regla_ssh(be):
    be.create_rule("sg1", {"direction": "ingress", "protocol": "tcp", "port_min": 22, "remote_ip": "0.0.0.0/0"})
    kw = be._conn.network.calls[-1][1]
    assert kw["port_range_min"] == 22 and kw["port_range_max"] == 22 and kw["protocol"] == "tcp"
    be.create_rule("sg1", {"direction": "ingress", "protocol": "any"})
    assert "protocol" not in be._conn.network.calls[-1][1]


def test_fallo_de_conexion_se_recuerda(be, monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("Forbidden (HTTP 403) identity")
    fake = be._conn
    fake.compute.servers = boom
    with pytest.raises(BackendError) as e:
        be.list_machines()
    assert "VPN" in str(e.value)
    assert be._conn is None          # la conexión rota se descarta
    be._conn = fake
    # el segundo intento no vuelve a llamar a la nube
    be._conn.compute.servers = lambda **k: pytest.fail("no debía reintentar")
    with pytest.raises(BackendError):
        be.list_machines()
    assert be.links() == []


def test_status_forzado_ignora_el_fallo_recordado(be, monkeypatch):
    import time
    be._fail = (time.time(), "sin VPN")
    assert be.status()["connected"] is False          # sin forzar: fallo recordado
    conn = NS(config=NS(config={"auth": {"project_name": "p", "username": "u"}}, region_name="r"),
              current_project_id="p1", authorize=lambda: "token")
    monkeypatch.setattr(openstack_be, "openstack", NS(connect=lambda **k: conn))
    st = be.status(force=True)                         # «Reintentar»: conexión nueva
    assert st["connected"] is True and be._fail is None and be._conn is conn
