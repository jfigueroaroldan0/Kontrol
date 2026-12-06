"""Configuración de Kontrol leída de variables de entorno."""
from __future__ import annotations

import os
from pathlib import Path

# Directorio de datos (base de datos SQLite con las etiquetas/módulos/notas).
DATA_DIR = Path(os.environ.get("KONTROL_DATA_DIR", Path.home() / ".local/share/kontrol"))
# Migración desde el nombre anterior (Nexora): mueve datos y base de datos.
_OLD_DIR = Path.home() / ".local/share/nexora"
if "KONTROL_DATA_DIR" not in os.environ and not DATA_DIR.exists() and _OLD_DIR.is_dir():
    _OLD_DIR.rename(DATA_DIR)
if (DATA_DIR / "nexora.db").exists() and not (DATA_DIR / "kontrol.db").exists():
    (DATA_DIR / "nexora.db").rename(DATA_DIR / "kontrol.db")
DB_PATH = Path(os.environ.get("KONTROL_DB", DATA_DIR / "kontrol.db"))

# Servidor — por defecto solo accesible desde la propia máquina.
HOST = os.environ.get("KONTROL_HOST", "127.0.0.1")
PORT = int(os.environ.get("KONTROL_PORT", "8080"))

# Conexión a libvirt (KVM/QEMU).
LIBVIRT_URI = os.environ.get("KONTROL_LIBVIRT_URI", "qemu:///system")

# LXC clásico: los contenedores de sistema suelen ser de root, así que las
# órdenes lxc-* se ejecutan con sudo salvo que se desactive.
LXC_SUDO = os.environ.get("KONTROL_LXC_SUDO", "1") not in ("0", "false", "no")

# Lista blanca de backends activos (por si quieres desactivar alguno).
ENABLED_BACKENDS = {
    b.strip()
    for b in os.environ.get("KONTROL_BACKENDS", "kvm,docker,lxc,openstack").split(",")
    if b.strip()
}


def _first_cloud() -> str:
    """Primera nube de clouds.yaml (la que se usa si no se indica otra)."""
    for path in (Path.cwd() / "clouds.yaml", Path.home() / ".config/openstack/clouds.yaml",
                 Path("/etc/openstack/clouds.yaml")):
        try:
            import yaml  # lo trae openstacksdk
            clouds = (yaml.safe_load(path.read_text()) or {}).get("clouds") or {}
            if clouds:
                return next(iter(clouds))
        except Exception:
            continue
    return ""


# OpenStack: nube de clouds.yaml (KONTROL_OS_CLOUD u OS_CLOUD; si no, la primera)
# y tiempo máximo de espera de cada llamada a la API, en segundos.
OS_CLOUD = os.environ.get("KONTROL_OS_CLOUD") or os.environ.get("OS_CLOUD") or _first_cloud()
OS_TIMEOUT = float(os.environ.get("KONTROL_OS_TIMEOUT", "8"))

DATA_DIR.mkdir(parents=True, exist_ok=True)
