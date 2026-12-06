"""Read a materialized Fabric/OneLake Parquet export with Delta schema metadata."""
from .duckdb_local import DuckDBParquetAdapter
from .storage import FABRIC_MANIFEST


class FabricLakehouseSnapshotAdapter(DuckDBParquetAdapter):
    manifest_name = FABRIC_MANIFEST

    def _files(self):
        return {
            table.name: sorted(table.glob("part-*.parquet"))
            for table in sorted((self.directory / "tables").glob("*")) if table.is_dir()
        }
