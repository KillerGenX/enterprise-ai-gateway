"""Supabase Auth verification, AES-256 Fernet vault crypto, virtual API keys & suite vault sync."""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
import sqlite3
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import jwt
from cryptography.fernet import Fernet, InvalidToken
from fastapi import Header, HTTPException

from app.core.config import PROJECT_ROOT, Settings, get_settings

_TOKEN_CACHE_TTL_SEC = 60.0
_TOKEN_CACHE_MAX_SIZE = 512
_TOKEN_CACHE: dict[str, tuple[float, AuthenticatedUser]] = {}

_SIBLING_VAULT_DBS: tuple[Path, ...] = (
    PROJECT_ROOT.parent / "enterprise-rfp-architect" / "backend" / "local_workspace.db",
    PROJECT_ROOT.parent / "autonomous-account-strategy-agent" / "backend" / "local_agent_workspace.db",
    PROJECT_ROOT.parent / "enterprise-data-to-deck" / "backend" / "local_deck_workspace.db",
)


@dataclass(frozen=True)
class AuthenticatedUser:
    user_id: str
    email: str
    is_authenticated: bool
    access_token: str = ""


def _get_fernet(settings: Settings | None = None) -> Fernet:
    cfg = settings or get_settings()
    raw_secret = cfg.vault_master_key or "enterprise-rfp-local-dev-master-key-change-in-prod"
    digest = hashlib.sha256(raw_secret.encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def _cache_token(token: str, user: AuthenticatedUser, now: float) -> None:
    if len(_TOKEN_CACHE) >= _TOKEN_CACHE_MAX_SIZE:
        expired = [k for k, (exp, _) in _TOKEN_CACHE.items() if exp <= now]
        for k in expired:
            _TOKEN_CACHE.pop(k, None)
        if len(_TOKEN_CACHE) >= _TOKEN_CACHE_MAX_SIZE:
            _TOKEN_CACHE.clear()
    _TOKEN_CACHE[token] = (now + _TOKEN_CACHE_TTL_SEC, user)


def encrypt_secret_dict(data: dict[str, Any]) -> str:
    """Encrypt a dictionary of secrets with AES-256 Fernet derived from vault_master_key."""
    fernet = _get_fernet()
    serialized = json.dumps(data, ensure_ascii=False).encode("utf-8")
    return fernet.encrypt(serialized).decode("utf-8")


def decrypt_secret_dict(blob: str) -> dict[str, Any]:
    """Decrypt a Fernet-encrypted JSON blob into a dictionary."""
    if not blob or not isinstance(blob, str):
        raise ValueError("Encrypted secret blob is empty or invalid.")
    fernet = _get_fernet()
    try:
        raw = fernet.decrypt(blob.encode("utf-8")).decode("utf-8")
        parsed = json.loads(raw)
    except (InvalidToken, json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise ValueError("Failed to decrypt secret payload with configured vault_master_key.") from exc
    if not isinstance(parsed, dict):
        raise ValueError("Decrypted secret payload must be a JSON object.")
    return parsed


def mask_secret(secret: str) -> str:
    """Mask an API key or secret while preserving minimal prefix/suffix for identification."""
    s = (secret or "").strip()
    if not s:
        return ""
    if len(s) <= 8:
        return "••••" + s[-2:]
    return f"{s[:4]}••••{s[-4:]}"


def hash_virtual_key(raw_key: str) -> str:
    """Return the SHA-256 hex digest of a gateway virtual API key."""
    return hashlib.sha256((raw_key or "").strip().encode("utf-8")).hexdigest()


def generate_virtual_key() -> tuple[str, str, str]:
    """Generate a new gateway virtual key returning (raw_key, key_hash, key_prefix)."""
    raw_key = f"egw_live_{secrets.token_hex(16)}"
    key_hash = hash_virtual_key(raw_key)
    key_prefix = raw_key[:14] + "..."
    return raw_key, key_hash, key_prefix


async def resolve_user(
    authorization: str | None = Header(default=None),
    x_workspace_user: str | None = Header(default=None),
) -> AuthenticatedUser:
    """Verify Supabase Bearer JWT via /auth/v1/user (60s cache) or HS256 secret fallback."""
    settings = get_settings()

    if authorization and authorization.lower().startswith("bearer "):
        token = authorization.split(" ", 1)[1].strip()
        if not token:
            raise HTTPException(status_code=401, detail="Empty Bearer token.")

        now = time.time()
        cached = _TOKEN_CACHE.get(token)
        if cached and cached[0] > now:
            return cached[1]

        if settings.supabase_configured:
            auth_url = f"{settings.supabase_url.rstrip('/')}/auth/v1/user"
            try:
                async with httpx.AsyncClient(timeout=10.0) as client:
                    resp = await client.get(
                        auth_url,
                        headers={
                            "apikey": settings.supabase_publishable_key,
                            "Authorization": f"Bearer {token}",
                        },
                    )
                if resp.status_code == 200:
                    data = resp.json()
                    uid = str(data.get("id") or "").strip()
                    email = str(data.get("email") or "supabase-user").strip()
                    if uid:
                        user = AuthenticatedUser(
                            user_id=uid,
                            email=email,
                            is_authenticated=True,
                            access_token=token,
                        )
                        _cache_token(token, user, now)
                        return user
                raise HTTPException(status_code=401, detail="Invalid or expired Supabase session token.")
            except HTTPException:
                raise
            except Exception as exc:
                raise HTTPException(status_code=502, detail=f"Supabase Auth unreachable: {exc}") from exc

        if settings.supabase_jwt_secret:
            try:
                claims = jwt.decode(
                    token,
                    settings.supabase_jwt_secret,
                    algorithms=["HS256"],
                    options={"verify_aud": False},
                )
                sub = str(claims.get("sub") or "").strip()
                if not sub:
                    raise HTTPException(status_code=401, detail="JWT missing subject.")
                user = AuthenticatedUser(
                    user_id=sub,
                    email=str(claims.get("email") or "user").strip(),
                    is_authenticated=True,
                    access_token=token,
                )
                _cache_token(token, user, now)
                return user
            except jwt.PyJWTError as exc:
                raise HTTPException(status_code=401, detail=f"Invalid JWT: {exc}") from exc

        raise HTTPException(status_code=401, detail="Supabase Auth verification not configured on server.")

    if x_workspace_user and not settings.supabase_jwt_secret:
        clean_uid = "".join(ch for ch in x_workspace_user.strip() if ch.isalnum() or ch in "-_@.")[:64]
        if clean_uid:
            return AuthenticatedUser(user_id=clean_uid, email=clean_uid, is_authenticated=True)

    return AuthenticatedUser(user_id="demo-public", email="demo@public.sandbox", is_authenticated=False)


def _has_usable_credentials(creds: dict[str, Any]) -> bool:
    return any(
        bool(str(creds.get(field) or "").strip())
        for field in ("gemini_api_key", "openai_api_key", "vertex_service_account_json")
    )


def _pull_supabase_vault(user_id: str, access_token: str, settings: Settings) -> dict[str, Any] | None:
    if not (settings.supabase_configured and access_token and user_id):
        return None
    url = f"{settings.supabase_url.rstrip('/')}/rest/v1/user_credentials"
    headers = {
        "apikey": settings.supabase_publishable_key,
        "Authorization": f"Bearer {access_token}",
        "Content-Type": "application/json",
    }
    try:
        with httpx.Client(timeout=6.0) as client:
            resp = client.get(url, headers=headers, params={"user_id": f"eq.{user_id}", "select": "*"})
        if resp.status_code != 200:
            return None
        rows = resp.json()
        if not rows:
            return None
        row = rows[0]
        blob = str(row.get("encrypted_blob") or "")
        if not blob:
            return None
        decrypted = decrypt_secret_dict(blob)
        decrypted["default_provider"] = str(row.get("default_provider") or decrypted.get("default_provider") or "gemini")
        decrypted["embedding_mode"] = str(row.get("embedding_mode") or decrypted.get("embedding_mode") or "local_free")
        return decrypted
    except Exception:
        return None


def _read_sibling_sqlite_vault(db_path: Path, user_id: str) -> tuple[str, dict[str, Any]] | None:
    if not db_path.is_file():
        return None
    try:
        uri = f"file:{db_path.as_posix()}?mode=ro"
        with sqlite3.connect(uri, uri=True, timeout=3.0) as conn:
            conn.row_factory = sqlite3.Row
            tables = {
                row["name"]
                for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
            }
            if "user_credentials" not in tables:
                return None
            columns = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(user_credentials)").fetchall()
            }
            if "user_id" not in columns or "encrypted_blob" not in columns:
                return None

            select_cols = ["encrypted_blob"]
            for optional in ("default_provider", "embedding_mode", "updated_at"):
                if optional in columns:
                    select_cols.append(optional)
            query = f"SELECT {', '.join(select_cols)} FROM user_credentials WHERE user_id = ? LIMIT 1"
            row = conn.execute(query, (user_id,)).fetchone()
            if not row:
                return None

            decrypted = decrypt_secret_dict(str(row["encrypted_blob"]))
            if "default_provider" in columns and row["default_provider"]:
                decrypted["default_provider"] = str(row["default_provider"])
            else:
                decrypted.setdefault("default_provider", "gemini")
            if "embedding_mode" in columns and row["embedding_mode"]:
                decrypted["embedding_mode"] = str(row["embedding_mode"])
            else:
                decrypted.setdefault("embedding_mode", "local_free")
            updated_at = str(row["updated_at"]) if "updated_at" in columns and row["updated_at"] else ""
            return updated_at, decrypted
    except Exception:
        return None


def fetch_suite_vault_credentials(user_id: str, access_token: str = "") -> dict[str, Any] | None:
    """Fetch decrypted BYOK credentials from shared Supabase vault or sibling suite SQLite DBs."""
    clean_uid = (user_id or "").strip()
    if not clean_uid:
        return None

    settings = get_settings()

    # 1. Shared Supabase public.user_credentials first (when authenticated with access token).
    cloud_creds = _pull_supabase_vault(clean_uid, access_token, settings)
    if cloud_creds is not None:
        return cloud_creds

    # 2. Fallback to sibling suite local SQLite DBs strictly matching user_id.
    populated: list[tuple[str, dict[str, Any]]] = []
    empty_fallback: list[tuple[str, dict[str, Any]]] = []
    for db_path in _SIBLING_VAULT_DBS:
        result = _read_sibling_sqlite_vault(db_path, clean_uid)
        if result is None:
            continue
        updated_at, creds = result
        if _has_usable_credentials(creds):
            populated.append((updated_at, creds))
        else:
            empty_fallback.append((updated_at, creds))

    if populated:
        populated.sort(key=lambda item: item[0], reverse=True)
        return populated[0][1]
    if empty_fallback:
        empty_fallback.sort(key=lambda item: item[0], reverse=True)
        return empty_fallback[0][1]
    return None
