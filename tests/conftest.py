"""Configuración de tests: base de datos y datos en un directorio temporal."""
import os
import tempfile

# Debe fijarse ANTES de importar la app (config lee el entorno al importarse).
_tmp = tempfile.mkdtemp(prefix="kontrol-test-")
os.environ.setdefault("KONTROL_DATA_DIR", _tmp)
os.environ.setdefault("KONTROL_DB", os.path.join(_tmp, "test.db"))
# Sin backends reales en CI.
os.environ.setdefault("KONTROL_BACKENDS", "kvm,docker,lxc")
