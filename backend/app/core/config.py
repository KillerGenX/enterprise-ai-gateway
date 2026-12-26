"""Application settings loaded from environment variables (Enterprise AI Gateway v1.0)."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

PROJECT_ROOT = Path(__file__).resolve().parents[3]


class Settings(BaseSettings):
    """Runtime configuration for the Sovereign LLM Proxy & FinOps Control Plane."""

    app_name: str = "Enterprise AI Gateway — Sovereign LLM Proxy & FinOps Control Plane"
    app_version: str = "1.0.0"
    app_env: str = "development"
    cors_origins: str = "http://localhost:3004,http://localhost:3000"

    # Shared Supabase Suite Auth & Vault Sync
    supabase_url: str = ""
    supabase_publishable_key: str = ""
    supabase_jwt_secret: str = ""
    vault_master_key: str = "enterprise-rfp-local-dev-master-key-change-in-prod"

    # FinOps FX Conversion & Local SQLite Store
    default_idr_per_usd: float = 16200.0
    storage_db_path: Path = PROJECT_ROOT / "backend" / "local_gateway_workspace.db"

    model_config = SettingsConfigDict(
        env_file=str(PROJECT_ROOT / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @property
    def cors_origins_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def supabase_configured(self) -> bool:
        return bool(self.supabase_url and self.supabase_publishable_key)


@lru_cache
def get_settings() -> Settings:
    return Settings()
