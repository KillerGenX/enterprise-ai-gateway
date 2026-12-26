"""Unified upstream LLM client for Enterprise AI Gateway v1.0.

Supports:
- Google Cloud Vertex AI (RS256 Service Account OAuth2 JWT + v1/v1beta1 fallback)
- Google Gemini AI Studio (`x-goog-api-key`)
- Any OpenAI-Compatible API endpoint (`Authorization: Bearer`, `/chat/completions`)

Includes SSRF guardrails on custom Base URLs, Gemini reasoning `thought: true`
filtering, live model discovery, token pricing estimation, and lightweight health pings.
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
import logging
import re
import socket
import threading
import time
from typing import Any
from urllib.parse import urlparse

import httpx
import jwt

logger = logging.getLogger("ai_gateway.upstream")

_VERTEX_TOKEN_LOCK = threading.Lock()
_VERTEX_TOKEN_CACHE: dict[str, tuple[float, str]] = {}

_VERTEX_FALLBACK_MODELS: list[dict[str, str]] = [
    {"id": "gemini-2.5-flash", "label": "Gemini 2.5 Flash (Vertex AI)", "meta": "1M ctx · fast"},
    {"id": "gemini-2.5-pro", "label": "Gemini 2.5 Pro (Vertex AI)", "meta": "1M ctx · reasoning"},
    {"id": "gemini-2.5-flash-lite", "label": "Gemini 2.5 Flash-Lite (Vertex AI)", "meta": "1M ctx · economy"},
    {"id": "gemini-2.0-flash", "label": "Gemini 2.0 Flash (Vertex AI)", "meta": "1M ctx · stable"},
    {"id": "gemini-2.0-flash-lite", "label": "Gemini 2.0 Flash-Lite (Vertex AI)", "meta": "1M ctx · economy"},
]

_NON_CHAT_KEYWORDS = (
    "embedding",
    "embed-",
    "whisper",
    "tts-",
    "dall-e",
    "moderation",
    "transcribe",
    "realtime",
    "audio-preview",
    "imagen",
    "veo-",
    "aqa",
    "rerank",
    "babbage",
    "davinci",
    "sora",
)

# Default USD per 1M tokens: (substring_match, input_usd_per_1m, output_usd_per_1m)
# Ordered from most specific to least specific.
_DEFAULT_PRICING_TABLE: list[tuple[str, float, float]] = [
    # Gemini family
    ("gemini-4", 1.50, 7.50),
    ("gemini-3", 1.25, 6.00),
    ("gemini-2.5-flash-lite", 0.10, 0.40),
    ("gemini-2.5-flash", 0.30, 2.50),
    ("gemini-2.5-pro", 1.25, 10.00),
    ("gemini-2.0-flash-lite", 0.075, 0.30),
    ("gemini-2.0-flash", 0.10, 0.40),
    ("gemini-1.5-flash", 0.075, 0.30),
    ("gemini-1.5-pro", 1.25, 5.00),
    # OpenAI family
    ("gpt-4.1-nano", 0.10, 0.40),
    ("gpt-4.1-mini", 0.40, 1.60),
    ("gpt-4.1", 2.00, 8.00),
    ("gpt-4o-mini", 0.15, 0.60),
    ("gpt-4o", 2.50, 10.00),
    ("gpt-4-turbo", 10.00, 30.00),
    ("gpt-3.5", 0.50, 1.50),
    ("o4-mini", 1.10, 4.40),
    ("o3-mini", 1.10, 4.40),
    ("o3", 2.00, 8.00),
    ("o1-mini", 1.10, 4.40),
    ("o1", 15.00, 60.00),
    # DeepSeek family
    ("deepseek-r1", 0.55, 2.19),
    ("deepseek-reasoner", 0.55, 2.19),
    ("deepseek-chat", 0.27, 1.10),
    ("deepseek-v3", 0.27, 1.10),
    ("deepseek", 0.27, 1.10),
    # Anthropic Claude (via compatible proxy/router)
    ("claude-3-5-haiku", 0.80, 4.00),
    ("claude-3.5-haiku", 0.80, 4.00),
    ("claude-haiku", 0.80, 4.00),
    ("claude-opus", 15.00, 75.00),
    ("claude-3-7-sonnet", 3.00, 15.00),
    ("claude-3.7-sonnet", 3.00, 15.00),
    ("claude-3-5-sonnet", 3.00, 15.00),
    ("claude-3.5-sonnet", 3.00, 15.00),
    ("claude-sonnet", 3.00, 15.00),
    # Llama / Qwen / Mistral / Open-weight
    ("llama-3.3", 0.12, 0.30),
    ("llama-3.1-405b", 2.00, 2.00),
    ("llama-3.1-70b", 0.35, 0.40),
    ("llama-3.1-8b", 0.05, 0.08),
    ("llama-4", 0.18, 0.60),
    ("llama", 0.20, 0.60),
    ("qwen-2.5-coder", 0.20, 0.60),
    ("qwen", 0.20, 0.60),
    ("mistral-large", 2.00, 6.00),
    ("mistral-small", 0.15, 0.60),
    ("mistral", 0.25, 0.75),
]
_FALLBACK_INPUT_USD_PER_1M = 0.50
_FALLBACK_OUTPUT_USD_PER_1M = 1.50


class UpstreamCallError(Exception):
    """Structured error raised when an upstream provider call fails."""

    def __init__(self, status_code: int, detail: str) -> None:
        self.status_code = int(status_code or 502)
        self.detail = str(detail or "Upstream provider call failed.")
        super().__init__(f"[HTTP {self.status_code}] {self.detail}")


def lookup_model_pricing(model: str) -> tuple[float, float]:
    """Return `(input_usd_per_1m, output_usd_per_1m)` default rates for a model name."""
    low = (model or "").strip().lower().removeprefix("models/")
    for pattern, inp_rate, out_rate in _DEFAULT_PRICING_TABLE:
        if pattern in low:
            return inp_rate, out_rate
    return _FALLBACK_INPUT_USD_PER_1M, _FALLBACK_OUTPUT_USD_PER_1M


def estimate_cost_usd(
    model: str,
    prompt_tokens: int,
    completion_tokens: int,
    input_override: float = 0.0,
    output_override: float = 0.0,
) -> float:
    """Estimate USD cost for a single chat completion call."""
    default_in, default_out = lookup_model_pricing(model)
    rate_in = float(input_override) if (input_override and input_override > 0) else default_in
    rate_out = float(output_override) if (output_override and output_override > 0) else default_out
    p_tok = max(0, int(prompt_tokens or 0))
    c_tok = max(0, int(completion_tokens or 0))
    cost = (p_tok / 1_000_000.0) * rate_in + (c_tok / 1_000_000.0) * rate_out
    return round(cost, 8)


def _is_safe_public_url(raw_url: str) -> tuple[bool, str]:
    """SSRF guard: block loopback, link-local, metadata, multicast, and private IPs."""
    try:
        parsed = urlparse((raw_url or "").strip())
    except Exception:
        return False, "invalid URL format"
    if parsed.scheme not in ("http", "https"):
        return False, f"unsupported scheme '{parsed.scheme}'"
    host = (parsed.hostname or "").strip().lower()
    if not host:
        return False, "missing hostname"
    if (
        host in ("localhost", "127.0.0.1", "0.0.0.0", "::1", "metadata.google.internal")
        or host.endswith(".local")
        or host.endswith(".internal")
    ):
        return False, f"private/loopback host '{host}'"
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
            return False, f"non-public IP '{host}'"
        return True, "ok"
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), proto=socket.IPPROTO_TCP)
        for info in infos:
            addr = ipaddress.ip_address(info[4][0])
            if (
                addr.is_private
                or addr.is_loopback
                or addr.is_link_local
                or addr.is_multicast
                or addr.is_reserved
                or addr.is_unspecified
            ):
                return False, f"host resolves to private IP '{addr}'"
    except Exception:
        # DNS lookup failures will surface cleanly as HTTP connection errors.
        pass
    return True, "ok"


def _fmt_ctx(tokens: Any) -> str:
    try:
        n = int(tokens)
    except (TypeError, ValueError):
        return ""
    if n >= 1_000_000:
        return f"{n / 1_000_000:.1f}M ctx".replace(".0M", "M")
    if n >= 1_000:
        return f"{round(n / 1_000)}K ctx"
    return ""


def _model_rank(model_id: str, provider: str) -> tuple[int, str]:
    low = model_id.lower()
    if provider in ("gemini", "vertex"):
        if "gemini-4" in low:
            return (0, low)
        if "gemini-3" in low:
            return (1, low)
        if "gemini-2.5-flash" in low and "lite" not in low:
            return (2, low)
        if "gemini-2.5-pro" in low:
            return (3, low)
        if "gemini-2.5" in low:
            return (4, low)
        if "gemini-2.0-flash" in low:
            return (5, low)
        return (6, low)
    for idx, prefix in enumerate(
        ("gpt-4.1", "gpt-4o", "o4", "o3", "claude-3.7", "claude-3.5", "gemini-2.5", "deepseek", "llama-3.3", "qwen")
    ):
        if prefix in low:
            return (idx, low)
    return (20, low)


def _vertex_host(location: str) -> tuple[str, str]:
    loc = (location or "global").strip().lower() or "global"
    if not re.fullmatch(r"[a-z0-9-]+", loc):
        raise ValueError("Invalid Google Cloud location (use e.g. 'global', 'us-central1', or 'asia-southeast1').")
    host = "aiplatform.googleapis.com" if loc == "global" else f"{loc}-aiplatform.googleapis.com"
    return loc, host


def mint_vertex_access_token(
    service_account_json: str,
    project_id_override: str = "",
) -> tuple[str, str, str]:
    """Mint (and cache) an RS256 OAuth2 access token from a Google Cloud Service Account JSON.

    Returns `(access_token, project_id, client_email)`.
    """
    raw = (service_account_json or "").strip()
    if not raw:
        raise ValueError("Google Cloud Service Account JSON is required.")
    try:
        sa = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ValueError("Invalid Service Account JSON.") from exc
    if not isinstance(sa, dict):
        raise ValueError("Service Account JSON must be a JSON object.")

    client_email = str(sa.get("client_email") or "").strip()
    private_key = str(sa.get("private_key") or "").replace("\\n", "\n").strip()
    project_id = (project_id_override or "").strip() or str(sa.get("project_id") or "").strip()
    token_uri = str(sa.get("token_uri") or "https://oauth2.googleapis.com/token").strip()

    if not client_email or "PRIVATE KEY" not in private_key:
        raise ValueError("Service Account JSON must include valid `client_email` and `private_key`.")
    if not project_id:
        raise ValueError("GCP Project ID is missing. Provide `project_id` in the JSON or Project ID field.")

    safe_tok, tok_reason = _is_safe_public_url(token_uri)
    if not safe_tok:
        raise ValueError(f"Blocked token_uri ({tok_reason}).")

    cache_key = hashlib.sha256(f"{client_email}:{project_id}:{private_key[:64]}".encode("utf-8")).hexdigest()
    now = time.time()
    with _VERTEX_TOKEN_LOCK:
        cached = _VERTEX_TOKEN_CACHE.get(cache_key)
        if cached and cached[0] > now:
            return cached[1], project_id, client_email

    iat = int(now)
    try:
        assertion = jwt.encode(
            {
                "iss": client_email,
                "sub": client_email,
                "scope": "https://www.googleapis.com/auth/cloud-platform",
                "aud": token_uri,
                "iat": iat,
                "exp": iat + 3600,
            },
            private_key,
            algorithm="RS256",
        )
    except Exception as exc:
        raise ValueError(f"Could not sign Service Account private key: {exc.__class__.__name__}") from exc

    try:
        with httpx.Client(timeout=15.0) as client:
            resp = client.post(
                token_uri,
                data={"grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer", "assertion": assertion},
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
    except httpx.HTTPError as exc:
        raise ValueError(f"Could not reach Google OAuth2 endpoint: {exc.__class__.__name__}") from exc

    if resp.status_code != 200:
        err_msg = ""
        try:
            body = resp.json()
            err_msg = str(body.get("error_description") or body.get("error") or "")[:180]
        except Exception:
            pass
        raise ValueError(
            f"Google OAuth2 rejected Service Account (HTTP {resp.status_code}): {err_msg or 'check key/status'}"
        )

    tok_data = resp.json()
    access_token = str(tok_data.get("access_token") or "")
    expires_in = int(tok_data.get("expires_in") or 3600)
    if not access_token:
        raise ValueError("Google OAuth2 response did not contain an access_token.")

    with _VERTEX_TOKEN_LOCK:
        _VERTEX_TOKEN_CACHE[cache_key] = (now + max(60, expires_in - 300), access_token)
    return access_token, project_id, client_email


def discover_upstream_models(
    provider: str,
    api_key: str = "",
    base_url: str = "https://api.openai.com/v1",
    vertex_service_account_json: str = "",
    vertex_project_id: str = "",
    vertex_location: str = "global",
) -> list[dict[str, str]]:
    """Discover available chat models from Vertex AI, Gemini AI Studio, or OpenAI-compatible APIs."""
    prov = (provider or "").strip().lower()

    if prov == "vertex":
        access_token, eff_project, _ = mint_vertex_access_token(vertex_service_account_json, vertex_project_id)
        loc, host = _vertex_host(vertex_location)
        headers = {"Authorization": f"Bearer {access_token}", "x-goog-user-project": eff_project}
        list_url = f"https://{host}/v1beta1/publishers/google/models?pageSize=100"
        results: list[dict[str, str]] = []
        seen: set[str] = set()
        try:
            with httpx.Client(timeout=15.0) as client:
                resp = client.get(list_url, headers=headers)
            if resp.status_code == 200:
                raw_models = resp.json().get("publisherModels") or resp.json().get("models") or []
                for m in raw_models:
                    if not isinstance(m, dict):
                        continue
                    name = str(m.get("name") or "")
                    mid = name.split("/models/")[-1].strip() if "/models/" in name else name.strip()
                    if not mid or mid in seen:
                        continue
                    low = mid.lower()
                    if "gemini" not in low or any(bad in low for bad in _NON_CHAT_KEYWORDS):
                        continue
                    seen.add(mid)
                    label = str(m.get("displayName") or mid)
                    results.append({"id": mid, "label": label, "meta": f"Vertex · {loc}"})
        except httpx.HTTPError:
            pass

        if results:
            results.sort(key=lambda item: _model_rank(item["id"], "vertex"))
            return results

        probe_url = (
            f"https://{host}/v1/projects/{eff_project}/locations/{loc}"
            "/publishers/google/models/gemini-2.5-flash:countTokens"
        )
        try:
            with httpx.Client(timeout=15.0) as client:
                probe = client.post(
                    probe_url,
                    headers={**headers, "Content-Type": "application/json"},
                    json={"contents": [{"role": "user", "parts": [{"text": "ping"}]}]},
                )
            if probe.status_code in (401, 403):
                detail = _extract_error_message(probe)
                raise ValueError(
                    f"Vertex AI access denied (HTTP {probe.status_code}) on project '{eff_project}'. "
                    f"Ensure Vertex AI API is enabled and Service Account has 'Vertex AI User'. {detail}"
                )
        except httpx.HTTPError as exc:
            raise ValueError(f"Could not reach Vertex AI endpoint ({host}): {exc.__class__.__name__}") from exc

        return [{**m, "meta": f"{m['meta']} · {loc}"} for m in _VERTEX_FALLBACK_MODELS]

    key = (api_key or "").strip()
    if not key:
        raise ValueError("API key is required to scan available models.")

    if prov == "gemini":
        url = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=100"
        try:
            with httpx.Client(timeout=15.0) as client:
                resp = client.get(url, headers={"x-goog-api-key": key})
        except httpx.HTTPError as exc:
            raise ValueError(f"Could not connect to Gemini API: {exc.__class__.__name__}") from exc

        if resp.status_code in (401, 403):
            raise ValueError("Gemini rejected the API key (401/403). Verify key validity and Gemini API access.")
        if resp.status_code != 200:
            raise ValueError(f"Gemini model scan returned HTTP {resp.status_code}.")

        raw_models = resp.json().get("models") or []
        results = []
        seen = set()
        for m in raw_models:
            if not isinstance(m, dict):
                continue
            methods = m.get("supportedGenerationMethods") or []
            if "generateContent" not in methods:
                continue
            mid = str(m.get("name") or "").removeprefix("models/").strip()
            if not mid or mid in seen or any(bad in mid.lower() for bad in _NON_CHAT_KEYWORDS):
                continue
            seen.add(mid)
            display = str(m.get("displayName") or mid)
            ctx = _fmt_ctx(m.get("inputTokenLimit"))
            results.append({"id": mid, "label": display, "meta": ctx or "generateContent"})

        results.sort(key=lambda item: _model_rank(item["id"], "gemini"))
        if not results:
            raise ValueError("Connected to Gemini API, but no generateContent models were returned.")
        return results

    if prov == "openai":
        base = (base_url or "https://api.openai.com/v1").strip().rstrip("/")
        safe, reason = _is_safe_public_url(base)
        if not safe:
            raise ValueError(f"Blocked Base URL ({reason}). Provide a valid public https:// API endpoint.")

        models_url = base if base.endswith("/models") else f"{base}/models"
        try:
            with httpx.Client(timeout=15.0) as client:
                resp = client.get(models_url, headers={"Authorization": f"Bearer {key}"})
        except httpx.HTTPError as exc:
            raise ValueError(f"Could not connect to endpoint: {exc.__class__.__name__}") from exc

        if resp.status_code in (401, 403):
            raise ValueError("Provider rejected the API key (401/403). Check your key and endpoint URL.")
        if resp.status_code != 200:
            raise ValueError(f"Endpoint returned HTTP {resp.status_code} when listing models.")

        body = resp.json()
        raw_items = body.get("data") if isinstance(body, dict) else (body if isinstance(body, list) else [])
        results = []
        seen = set()
        for m in raw_items or []:
            if not isinstance(m, dict):
                continue
            mid = str(m.get("id") or "").strip()
            if not mid or mid in seen or any(bad in mid.lower() for bad in _NON_CHAT_KEYWORDS):
                continue
            seen.add(mid)
            label = str(m.get("name") or mid)
            meta = _fmt_ctx(m.get("context_length")) or str(m.get("owned_by") or "")
            results.append({"id": mid, "label": label, "meta": meta})

        results.sort(key=lambda item: _model_rank(item["id"], "openai"))
        if not results:
            raise ValueError("Connected to endpoint, but no chat models were returned.")
        return results

    raise ValueError(f"Unsupported upstream provider '{provider}'.")


def _extract_error_message(resp: httpx.Response) -> str:
    try:
        data = resp.json()
        if isinstance(data, dict):
            err = data.get("error")
            if isinstance(err, dict):
                return str(err.get("message") or err.get("status") or "")[:240]
            if isinstance(err, str):
                return err[:240]
            msg = data.get("message")
            if msg:
                return str(msg)[:240]
    except Exception:
        pass
    try:
        return (resp.text or "").strip()[:200]
    except Exception:
        return ""


def _content_to_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        chunks: list[str] = []
        for item in content:
            if isinstance(item, dict):
                text = item.get("text")
                if text:
                    chunks.append(str(text))
            elif isinstance(item, str):
                chunks.append(item)
        return "\n".join(chunks)
    if content is None:
        return ""
    return str(content)


def _extract_gemini_text(data: dict[str, Any]) -> str:
    """Extract final answer text from Gemini candidates, skipping `thought: true` reasoning parts."""
    candidates = data.get("candidates") or []
    if not candidates or not isinstance(candidates[0], dict):
        return ""
    parts = (candidates[0].get("content") or {}).get("parts") or []
    answer_chunks = [
        str(p.get("text") or "")
        for p in parts
        if isinstance(p, dict) and p.get("text") and not p.get("thought")
    ]
    if answer_chunks:
        return "\n".join(answer_chunks).strip()
    all_chunks = [str(p.get("text") or "") for p in parts if isinstance(p, dict) and p.get("text")]
    return "\n".join(all_chunks).strip()


def _messages_to_gemini(messages: list[dict[str, Any]]) -> tuple[str, list[dict[str, Any]]]:
    system_parts: list[str] = []
    contents: list[dict[str, Any]] = []
    for msg in messages:
        if not isinstance(msg, dict):
            continue
        role = str(msg.get("role") or "user").strip().lower()
        text = _content_to_text(msg.get("content"))
        if not text.strip():
            continue
        if role == "system":
            system_parts.append(text)
            continue
        gem_role = "model" if role == "assistant" else "user"
        if contents and contents[-1]["role"] == gem_role:
            contents[-1]["parts"].append({"text": text})
        else:
            contents.append({"role": gem_role, "parts": [{"text": text}]})
    if not contents:
        contents = [{"role": "user", "parts": [{"text": "Hello"}]}]
    return "\n\n".join(system_parts).strip(), contents


def _estimate_tokens_fallback(text: str) -> int:
    return max(1, len(text or "") // 4) if text else 0


def _extract_upstream_fields(upstream_raw: dict[str, Any]) -> dict[str, str]:
    nested = upstream_raw.get("secrets") if isinstance(upstream_raw.get("secrets"), dict) else {}

    def _pick(*keys: str, default: str = "") -> str:
        for k in keys:
            val = upstream_raw.get(k)
            if val is not None and str(val).strip():
                return str(val).strip()
        for k in keys:
            val = nested.get(k)
            if val is not None and str(val).strip():
                return str(val).strip()
        return default

    return {
        "provider": _pick("provider", default="openai").lower(),
        "model": _pick("model").removeprefix("models/").strip(),
        "api_key": _pick("api_key", "apiKey"),
        "base_url": _pick("base_url", "openai_base_url", default="https://api.openai.com/v1").rstrip("/"),
        "vertex_sa": _pick("vertex_service_account_json", "service_account_json"),
        "vertex_project": _pick("vertex_project_id", "project_id"),
        "vertex_location": _pick("vertex_location", "location", default="global"),
    }


def _call_gemini_or_vertex(
    fields: dict[str, str],
    messages: list[dict[str, Any]],
    temperature: float,
    max_tokens: int,
    response_format: dict[str, Any] | None,
) -> tuple[str, int, int, int, str]:
    provider = fields["provider"]
    model = fields["model"] or "gemini-2.5-flash"
    system_prompt, contents = _messages_to_gemini(messages)

    if provider == "vertex":
        if not fields["vertex_sa"]:
            raise UpstreamCallError(401, "Vertex AI Service Account JSON is missing.")
        try:
            access_token, eff_project, _ = mint_vertex_access_token(fields["vertex_sa"], fields["vertex_project"])
            loc, host = _vertex_host(fields["vertex_location"])
        except ValueError as exc:
            raise UpstreamCallError(401, str(exc)) from exc
        url_v1 = (
            f"https://{host}/v1/projects/{eff_project}/locations/{loc}"
            f"/publishers/google/models/{model}:generateContent"
        )
        url_beta = (
            f"https://{host}/v1beta1/projects/{eff_project}/locations/{loc}"
            f"/publishers/google/models/{model}:generateContent"
        )
        headers = {
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json",
            "x-goog-user-project": eff_project,
        }
        provider_label = "Vertex AI"
    else:
        if not fields["api_key"]:
            raise UpstreamCallError(401, "Gemini API key is missing.")
        url_v1 = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        url_beta = url_v1
        headers = {"x-goog-api-key": fields["api_key"], "Content-Type": "application/json"}
        provider_label = "Gemini"

    wants_json = isinstance(response_format, dict) and response_format.get("type") == "json_object"

    def _build_body(with_json_mime: bool) -> dict[str, Any]:
        gen_cfg: dict[str, Any] = {
            "temperature": max(0.0, min(2.0, float(temperature))),
            "maxOutputTokens": max(1, int(max_tokens)),
        }
        if with_json_mime:
            gen_cfg["responseMimeType"] = "application/json"
        body: dict[str, Any] = {"contents": contents, "generationConfig": gen_cfg}
        if system_prompt:
            body["systemInstruction"] = {"parts": [{"text": system_prompt}]}
        return body

    t0 = time.perf_counter()
    timeout = httpx.Timeout(120.0, connect=15.0, write=15.0, pool=15.0)
    try:
        with httpx.Client(timeout=timeout) as client:
            resp = client.post(url_v1, headers=headers, json=_build_body(wants_json))
            active_url = url_v1
            if resp.status_code == 404 and url_beta != url_v1:
                resp = client.post(url_beta, headers=headers, json=_build_body(wants_json))
                active_url = url_beta
            if resp.status_code == 400 and wants_json:
                resp = client.post(active_url, headers=headers, json=_build_body(False))
    except httpx.TimeoutException as exc:
        raise UpstreamCallError(504, f"{provider_label} ({model}) timed out.") from exc
    except httpx.HTTPError as exc:
        raise UpstreamCallError(502, f"{provider_label} connection error: {exc.__class__.__name__}") from exc

    latency_ms = max(1, int((time.perf_counter() - t0) * 1000))
    if resp.status_code != 200:
        detail = _extract_error_message(resp) or "request rejected"
        raise UpstreamCallError(resp.status_code, f"{provider_label} HTTP {resp.status_code} ({model}): {detail}")

    try:
        data = resp.json()
    except Exception as exc:
        raise UpstreamCallError(502, f"{provider_label} ({model}) returned invalid JSON.") from exc

    assistant_text = _extract_gemini_text(data)
    if not assistant_text:
        finish = str((data.get("candidates") or [{}])[0].get("finishReason") or "EMPTY")
        raise UpstreamCallError(502, f"{provider_label} ({model}) returned empty content (finishReason={finish}).")

    usage = data.get("usageMetadata") if isinstance(data.get("usageMetadata"), dict) else {}
    prompt_tokens = int(usage.get("promptTokenCount") or 0)
    completion_tokens = int(usage.get("candidatesTokenCount") or 0) + int(usage.get("thoughtsTokenCount") or 0)
    if prompt_tokens <= 0:
        joined_in = " ".join(_content_to_text(m.get("content")) for m in messages if isinstance(m, dict))
        prompt_tokens = _estimate_tokens_fallback(joined_in)
    if completion_tokens <= 0:
        completion_tokens = _estimate_tokens_fallback(assistant_text)

    model_used = str(data.get("modelVersion") or model).strip() or model
    logger.info("upstream_ok provider=%s model=%s latency_ms=%d", provider, model_used, latency_ms)
    return assistant_text, prompt_tokens, completion_tokens, latency_ms, model_used


def _call_openai_compat(
    fields: dict[str, str],
    messages: list[dict[str, Any]],
    temperature: float,
    max_tokens: int,
    response_format: dict[str, Any] | None,
) -> tuple[str, int, int, int, str]:
    api_key = fields["api_key"]
    base_url = fields["base_url"] or "https://api.openai.com/v1"
    model = fields["model"] or "gpt-4o-mini"

    if not api_key:
        raise UpstreamCallError(401, "OpenAI-compatible API key is missing.")

    safe, reason = _is_safe_public_url(base_url)
    if not safe:
        raise UpstreamCallError(400, f"Blocked upstream Base URL ({reason}).")

    url = base_url if base_url.endswith("/chat/completions") else f"{base_url}/chat/completions"
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}

    clean_messages: list[dict[str, Any]] = []
    for m in messages:
        if not isinstance(m, dict):
            continue
        clean_messages.append(
            {
                "role": str(m.get("role") or "user"),
                "content": m.get("content") if m.get("content") is not None else "",
            }
        )
    if not clean_messages:
        clean_messages = [{"role": "user", "content": "Hello"}]

    payload: dict[str, Any] = {
        "model": model,
        "messages": clean_messages,
        "temperature": max(0.0, min(2.0, float(temperature))),
        "max_tokens": max(1, int(max_tokens)),
    }
    if response_format:
        payload["response_format"] = response_format

    t0 = time.perf_counter()
    timeout = httpx.Timeout(120.0, connect=15.0, write=15.0, pool=15.0)
    try:
        with httpx.Client(timeout=timeout) as client:
            resp = client.post(url, headers=headers, json=payload)
            if resp.status_code == 400 and "response_format" in payload:
                payload.pop("response_format", None)
                resp = client.post(url, headers=headers, json=payload)
    except httpx.TimeoutException as exc:
        raise UpstreamCallError(504, f"Upstream ({model}) timed out.") from exc
    except httpx.HTTPError as exc:
        raise UpstreamCallError(502, f"Upstream connection error: {exc.__class__.__name__}") from exc

    latency_ms = max(1, int((time.perf_counter() - t0) * 1000))
    if resp.status_code != 200:
        detail = _extract_error_message(resp) or "request rejected"
        raise UpstreamCallError(resp.status_code, f"Upstream HTTP {resp.status_code} ({model}): {detail}")

    try:
        data = resp.json()
    except Exception as exc:
        raise UpstreamCallError(502, f"Upstream ({model}) returned invalid JSON.") from exc

    choices = data.get("choices") or []
    if not choices or not isinstance(choices[0], dict):
        raise UpstreamCallError(502, f"Upstream ({model}) returned no completion choices.")
    msg_obj = choices[0].get("message") or {}
    assistant_text = _content_to_text(msg_obj.get("content")).strip()
    if not assistant_text:
        raise UpstreamCallError(502, f"Upstream ({model}) returned empty content.")

    usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
    prompt_tokens = int(usage.get("prompt_tokens") or 0)
    completion_tokens = int(usage.get("completion_tokens") or 0)
    if prompt_tokens <= 0:
        joined_in = " ".join(_content_to_text(m.get("content")) for m in clean_messages)
        prompt_tokens = _estimate_tokens_fallback(joined_in)
    if completion_tokens <= 0:
        completion_tokens = _estimate_tokens_fallback(assistant_text)

    model_used = str(data.get("model") or model).strip() or model
    logger.info("upstream_ok provider=openai model=%s latency_ms=%d", model_used, latency_ms)
    return assistant_text, prompt_tokens, completion_tokens, latency_ms, model_used


def call_upstream_chat(
    upstream_raw: dict[str, Any],
    messages: list[dict[str, Any]],
    temperature: float = 0.25,
    max_tokens: int = 2048,
    response_format: dict[str, Any] | None = None,
) -> tuple[str, int, int, int, str]:
    """Execute a live chat completion call against an upstream provider.

    Returns `(assistant_text, prompt_tokens, completion_tokens, latency_ms, model_used)`.
    Raises `UpstreamCallError(status_code, detail)` cleanly on any failure.
    """
    fields = _extract_upstream_fields(upstream_raw)
    provider = fields["provider"]
    if provider in ("vertex", "gemini"):
        return _call_gemini_or_vertex(fields, messages, temperature, max_tokens, response_format)
    if provider == "openai":
        return _call_openai_compat(fields, messages, temperature, max_tokens, response_format)
    raise UpstreamCallError(400, f"Unsupported upstream provider '{provider}'.")


def test_upstream_connection(upstream_raw: dict[str, Any]) -> tuple[bool, int, str]:
    """Run a lightweight connectivity & auth check against an upstream.

    Returns `(ok, latency_ms, detail)` without raising.
    """
    if upstream_raw.get("is_demo"):
        return True, 45, "Demo sandbox upstream healthy (synthetic mode — add live credentials for real calls)."

    fields = _extract_upstream_fields(upstream_raw)
    provider = fields["provider"]
    model = fields["model"]
    t0 = time.perf_counter()

    try:
        if provider == "vertex":
            if not fields["vertex_sa"]:
                return False, 0, "Vertex AI Service Account JSON is missing."
            access_token, eff_project, client_email = mint_vertex_access_token(
                fields["vertex_sa"], fields["vertex_project"]
            )
            loc, host = _vertex_host(fields["vertex_location"])
            target_model = model or "gemini-2.5-flash"
            headers = {
                "Authorization": f"Bearer {access_token}",
                "Content-Type": "application/json",
                "x-goog-user-project": eff_project,
            }
            payload = {"contents": [{"role": "user", "parts": [{"text": "ping"}]}]}
            url_v1 = (
                f"https://{host}/v1/projects/{eff_project}/locations/{loc}"
                f"/publishers/google/models/{target_model}:countTokens"
            )
            url_beta = (
                f"https://{host}/v1beta1/projects/{eff_project}/locations/{loc}"
                f"/publishers/google/models/{target_model}:countTokens"
            )
            with httpx.Client(timeout=15.0) as client:
                resp = client.post(url_v1, headers=headers, json=payload)
                if resp.status_code == 404:
                    resp = client.post(url_beta, headers=headers, json=payload)
            latency_ms = max(1, int((time.perf_counter() - t0) * 1000))
            if resp.status_code == 200:
                return True, latency_ms, f"Vertex AI healthy ({eff_project} · {loc} · {target_model} · {client_email.split('@')[0]})."
            return False, latency_ms, f"Vertex AI HTTP {resp.status_code}: {_extract_error_message(resp) or 'check IAM role & API status'}"

        if provider == "gemini":
            if not fields["api_key"]:
                return False, 0, "Gemini API key is missing."
            target_model = model or "gemini-2.5-flash"
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{target_model}:countTokens"
            with httpx.Client(timeout=15.0) as client:
                resp = client.post(
                    url,
                    headers={"x-goog-api-key": fields["api_key"], "Content-Type": "application/json"},
                    json={"contents": [{"role": "user", "parts": [{"text": "ping"}]}]},
                )
            latency_ms = max(1, int((time.perf_counter() - t0) * 1000))
            if resp.status_code == 200:
                return True, latency_ms, f"Gemini AI Studio healthy ({target_model})."
            return False, latency_ms, f"Gemini HTTP {resp.status_code}: {_extract_error_message(resp) or 'verify API key and model name'}"

        if provider == "openai":
            if not fields["api_key"]:
                return False, 0, "OpenAI-compatible API key is missing."
            base = fields["base_url"] or "https://api.openai.com/v1"
            safe, reason = _is_safe_public_url(base)
            if not safe:
                return False, 0, f"Blocked Base URL ({reason})."
            models_url = base if base.endswith("/models") else f"{base}/models"
            with httpx.Client(timeout=15.0) as client:
                resp = client.get(models_url, headers={"Authorization": f"Bearer {fields['api_key']}"})
            latency_ms = max(1, int((time.perf_counter() - t0) * 1000))
            if resp.status_code == 200:
                return True, latency_ms, f"OpenAI-compatible endpoint healthy ({model or 'ready'})."
            if resp.status_code in (404, 405):
                # Some compatible proxies disable GET /models — run a tiny chat completion ping.
                _, _, _, chat_ms, used = call_upstream_chat(
                    upstream_raw,
                    [{"role": "user", "content": "Reply with OK"}],
                    temperature=0.0,
                    max_tokens=8,
                )
                return True, chat_ms, f"OpenAI-compatible endpoint healthy via chat ping ({used})."
            return False, latency_ms, f"Upstream HTTP {resp.status_code}: {_extract_error_message(resp) or 'verify API key and base URL'}"

        return False, 0, f"Unsupported provider '{provider}'."
    except UpstreamCallError as exc:
        latency_ms = max(1, int((time.perf_counter() - t0) * 1000))
        return False, latency_ms, exc.detail
    except Exception as exc:
        latency_ms = max(1, int((time.perf_counter() - t0) * 1000))
        return False, latency_ms, f"Connection check failed: {exc.__class__.__name__}: {str(exc)[:180]}"
