import pytest

from toyama_pulse.adapters.fixture_builder import build_fixture, export_fabric_snapshot


@pytest.fixture(scope="session")
def local_snapshot(tmp_path_factory):
    local = tmp_path_factory.mktemp("lakehouse") / "local"
    build_fixture(local)
    return local


@pytest.fixture(scope="session")
def fabric_snapshot(tmp_path_factory, local_snapshot):
    fabric = tmp_path_factory.mktemp("export") / "fabric"
    export_fabric_snapshot(local_snapshot, fabric)
    return fabric
