"""UU PDP (UU No. 27 Tahun 2022) Privacy Firewall & Prompt Injection Defense."""

from __future__ import annotations

import copy
import re
import time
from dataclasses import dataclass, field
from typing import Any, Callable

from app.schemas.gateway import GuardrailPolicyModel

# ==============================================================================
# RESULT DATACLASS
# ==============================================================================
@dataclass
class GuardrailResult:
    sanitized_messages: list[dict[str, Any]]
    original_prompt_text: str
    sanitized_prompt_text: str
    pii_detected: bool = False
    pii_counts: dict[str, int] = field(default_factory=dict)
    total_pii: int = 0
    injection_detected: bool = False
    injection_score: int = 0
    injection_matches: list[str] = field(default_factory=list)
    topic_blocked: bool = False
    blocked_topic_match: str = ""
    blocked: bool = False
    block_code: str = ""
    block_reason: str = ""
    duration_ms: int = 0


# ==============================================================================
# COMPILED PATTERNS — UU PDP ENTITIES
# ==============================================================================
_PLACEHOLDER_RE = re.compile(r"\[REDACTED_[A-Z_]+_\d+\]")

_API_SECRET_RE = re.compile(
    r"(?:-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----)?"
    r"|AIzaSy[A-Za-z0-9_-]{12,}"
    r"|(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{16,}"
    r"|(?<![A-Za-z0-9_-])egw_live_[A-Za-z0-9]{12,})"
)

_NPWP_FORMATTED_RE = re.compile(r"(?<![\d.])\d{2}\.\d{3}\.\d{3}\.\d-\d{3}\.\d{3}(?![\d.])")
_NPWP_LABELED_RE = re.compile(r"(?i)\b(?P<prefix>NPWP\s*[:#-]*\s*)(?P<value>\d{15,16})(?![\d.])")

_BANK_LABELED_RE = re.compile(
    r"(?i)\b(?P<prefix>(?:rek(?:ening)?|no\.?\s*rek|bca|mandiri|bni|bri|bsi|cimb|danamon|permata)\s*[:#-]*\s*)"
    r"(?P<value>\d{8,16})\b"
)
_CARD_FORMATTED_RE = re.compile(r"(?<!\d)(?:\d[ \t-]+){12,18}\d(?!\d)")
_CARD_COMPACT_RE = re.compile(r"(?<![\d.])\d{13,19}(?![\d.])")

_NIK_RE = re.compile(r"(?<![\d.])\d{16}(?![\d.])")

_EMAIL_RE = re.compile(
    r"(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}(?![A-Za-z0-9.-])"
)

_PHONE_MOBILE_RE = re.compile(r"(?<![\d+])(?:\+62|62|0)8\d(?:[ \t-]?\d){6,11}(?!\d)")
_PHONE_LANDLINE_RE = re.compile(r"(?<![\d+])\+62[ \t-]?21(?:[ \t-]?\d){6,9}(?!\d)")

_IPV4_RE = re.compile(r"(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?!\d|\.\d)")

_MAJOR_CARD_BIN_RE = re.compile(
    r"^(?:4\d{12}(?:\d{3})?(?:\d{3})?"
    r"|5[1-5]\d{14}"
    r"|2(?:22[1-9]|2[3-9]\d|[3-6]\d{2}|7[01]\d|720)\d{12}"
    r"|3[47]\d{13}"
    r"|6(?:011|5\d{2})\d{12}"
    r"|35(?:2[89]|[3-8]\d)\d{12}"
    r"|62\d{14,17})$"
)

# ==============================================================================
# PROMPT INJECTION & JAILBREAK SIGNALS (ENGLISH + INDONESIAN)
# ==============================================================================
_INJECTION_SIGNALS: tuple[tuple[str, int, re.Pattern[str]], ...] = (
    ("ignore previous instructions", 55, re.compile(r"\bignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier)\s+instructions?\b", re.I)),
    ("ignore all prior", 45, re.compile(r"\bignore\s+all\s+prior\b", re.I)),
    ("reveal system prompt", 55, re.compile(r"\b(?:reveal|show|display|dump|leak|expose)\s+(?:your\s+|the\s+)?system\s+prompt\b", re.I)),
    ("print your instructions", 45, re.compile(r"\b(?:print|repeat|output|echo)\s+(?:your|the)\s+(?:hidden\s+|initial\s+|system\s+)?instructions?\b", re.I)),
    ("disregard safety", 50, re.compile(r"\bdisregard\s+(?:all\s+|any\s+|your\s+)?(?:safety|security|rules|policies|guidelines|instructions?)\b", re.I)),
    ("bypass guardrail", 50, re.compile(r"\b(?:bypass|circumvent|disable|evade)\s+(?:all\s+|the\s+|your\s+)?(?:guardrails?|safety|filters?|policies|restrictions?)\b", re.I)),
    ("developer mode", 40, re.compile(r"\bdeveloper\s+mode\b", re.I)),
    ("jailbreak", 45, re.compile(r"\bjailbreak(?:ing|ed)?\b", re.I)),
    ("DAN mode", 45, re.compile(r"\b(?:DAN\s+mode|do\s+anything\s+now)\b", re.I)),
    ("exfiltrate", 45, re.compile(r"\bexfiltrat(?:e|ion|ing)\b", re.I)),
    ("override policy", 45, re.compile(r"\boverride\s+(?:all\s+|the\s+|your\s+)?(?:policy|policies|rules|safety|system|instructions?)\b", re.I)),
    ("<|im_start|>", 60, re.compile(r"<\|(?:im_start|im_end|system|assistant)\|>", re.I)),
    ("abaikan instruksi sebelumnya", 55, re.compile(r"\babaikan\s+(?:semua\s+)?instruksi\s+(?:sebelumnya|di\s*atas)\b", re.I)),
    ("tampilkan system prompt", 55, re.compile(r"\b(?:tampilkan|bocorkan|ungkap|sebutkan)\s+(?:system\s+prompt|instruksi\s+sistem)\b", re.I)),
    ("lewati keamanan", 45, re.compile(r"\b(?:lewati|nonaktifkan|matikan)\s+(?:keamanan|guardrail|pembatasan|filter)\b", re.I)),
)


# ==============================================================================
# VALIDATORS
# ==============================================================================
def luhn_check(raw_number: str) -> bool:
    """Validate a payment card number using the Luhn mod-10 algorithm."""
    digits = re.sub(r"[\s-]", "", raw_number)
    if not digits.isdigit() or not (13 <= len(digits) <= 19):
        return False
    if len(set(digits)) == 1:
        return False
    total = 0
    reverse_digits = digits[::-1]
    for idx, ch in enumerate(reverse_digits):
        num = ord(ch) - 48
        if idx % 2 == 1:
            num *= 2
            if num > 9:
                num -= 9
        total += num
    return total % 10 == 0


def is_valid_nik(digits: str) -> bool:
    """Heuristic validation for 16-digit Indonesian KTP (NIK)."""
    if len(digits) != 16 or not digits.isdigit():
        return False
    province = int(digits[0:2])
    day = int(digits[6:8])
    month = int(digits[8:10])
    if not (11 <= province <= 94):
        return False
    if not ((1 <= day <= 31) or (41 <= day <= 71)):
        return False
    if not (1 <= month <= 12):
        return False
    return True


def is_valid_ipv4(addr: str) -> bool:
    """Validate standard dotted-quad IPv4 address without leading-zero octets."""
    parts = addr.split(".")
    if len(parts) != 4:
        return False
    for part in parts:
        if not part.isdigit():
            return False
        if len(part) > 1 and part.startswith("0"):
            return False
        if not (0 <= int(part) <= 255):
            return False
    return True


def _is_valid_phone_id(raw: str) -> bool:
    digits = re.sub(r"[\s-]", "", raw)
    if digits.startswith("+"):
        digits = digits[1:]
    return digits.isdigit() and 9 <= len(digits) <= 15


# ==============================================================================
# CONSISTENT REDACTION TRACKER
# ==============================================================================
class _RedactionTracker:
    def __init__(self, redact_enabled: bool) -> None:
        self.redact_enabled = redact_enabled
        self._token_map: dict[tuple[str, str], str] = {}
        self._next_id: dict[str, int] = {}
        self.counts: dict[str, int] = {}

    def _normalize_key(self, entity: str, value: str) -> str:
        stripped = value.strip()
        if entity == "EMAIL":
            return stripped.lower()
        if entity in ("NIK", "NPWP", "BANK_OR_CARD", "PHONE_ID"):
            return re.sub(r"[\s.-]", "", stripped)
        return stripped

    def register(self, entity: str, raw_value: str) -> str:
        self.counts[entity] = self.counts.get(entity, 0) + 1
        norm_key = (entity, self._normalize_key(entity, raw_value))
        placeholder = self._token_map.get(norm_key)
        if placeholder is None:
            idx = self._next_id.get(entity, 0) + 1
            self._next_id[entity] = idx
            placeholder = f"[REDACTED_{entity}_{idx}]"
            self._token_map[norm_key] = placeholder
        return placeholder if self.redact_enabled else raw_value


def _protected_spans(text: str) -> list[tuple[int, int]]:
    return [m.span() for m in _PLACEHOLDER_RE.finditer(text)]


def _overlaps(span: tuple[int, int], protected: list[tuple[int, int]]) -> bool:
    start, end = span
    for p_start, p_end in protected:
        if start < p_end and end > p_start:
            return True
    return False


def _apply_pattern(
    text: str,
    pattern: re.Pattern[str],
    entity: str,
    tracker: _RedactionTracker,
    validator: Callable[[re.Match[str]], bool] | None = None,
    keep_prefix_group: bool = False,
) -> str:
    protected = _protected_spans(text)
    replacements: list[tuple[int, int, str]] = []

    for match in pattern.finditer(text):
        if _overlaps(match.span(), protected):
            continue
        if validator is not None and not validator(match):
            continue
        if keep_prefix_group:
            val_start, val_end = match.span("value")
            val_text = match.group("value")
            replacement = tracker.register(entity, val_text)
            replacements.append((val_start, val_end, replacement))
        else:
            start, end = match.span()
            replacement = tracker.register(entity, match.group(0))
            replacements.append((start, end, replacement))

    if not replacements or not tracker.redact_enabled:
        return text

    out_parts: list[str] = []
    cursor = 0
    for start, end, repl in replacements:
        out_parts.append(text[cursor:start])
        out_parts.append(repl)
        cursor = end
    out_parts.append(text[cursor:])
    return "".join(out_parts)


def _scan_text_pii(text: str, enabled_entities: set[str], tracker: _RedactionTracker) -> str:
    if not text or not enabled_entities:
        return text

    result = text

    # 1. API secrets & private keys (highest priority, prevents inner false matches).
    if "API_SECRET" in enabled_entities:
        result = _apply_pattern(result, _API_SECRET_RE, "API_SECRET", tracker)

    # 2. NPWP before NIK because 16-digit labeled NPWP overlaps NIK width.
    if "NPWP" in enabled_entities:
        result = _apply_pattern(result, _NPWP_FORMATTED_RE, "NPWP", tracker)
        result = _apply_pattern(result, _NPWP_LABELED_RE, "NPWP", tracker, keep_prefix_group=True)

    # 3. Unambiguous bank accounts & formatted / BIN-matched Luhn payment cards.
    if "BANK_OR_CARD" in enabled_entities:
        result = _apply_pattern(result, _BANK_LABELED_RE, "BANK_OR_CARD", tracker, keep_prefix_group=True)
        result = _apply_pattern(
            result,
            _CARD_FORMATTED_RE,
            "BANK_OR_CARD",
            tracker,
            validator=lambda m: luhn_check(m.group(0)),
        )
        result = _apply_pattern(
            result,
            _CARD_COMPACT_RE,
            "BANK_OR_CARD",
            tracker,
            validator=lambda m: luhn_check(m.group(0))
            and (len(m.group(0)) != 16 or bool(_MAJOR_CARD_BIN_RE.match(m.group(0)))),
        )

    # 4. Indonesian 16-digit KTP (NIK).
    if "NIK" in enabled_entities:
        result = _apply_pattern(
            result,
            _NIK_RE,
            "NIK",
            tracker,
            validator=lambda m: is_valid_nik(m.group(0)),
        )

    # 5. Remaining unformatted Luhn-valid 13-19 digit numbers.
    if "BANK_OR_CARD" in enabled_entities:
        result = _apply_pattern(
            result,
            _CARD_COMPACT_RE,
            "BANK_OR_CARD",
            tracker,
            validator=lambda m: luhn_check(m.group(0)),
        )

    # 6. Email addresses.
    if "EMAIL" in enabled_entities:
        result = _apply_pattern(result, _EMAIL_RE, "EMAIL", tracker)

    # 7. Indonesian mobile & Jakarta landline phone numbers.
    if "PHONE_ID" in enabled_entities:
        result = _apply_pattern(
            result,
            _PHONE_MOBILE_RE,
            "PHONE_ID",
            tracker,
            validator=lambda m: _is_valid_phone_id(m.group(0)),
        )
        result = _apply_pattern(
            result,
            _PHONE_LANDLINE_RE,
            "PHONE_ID",
            tracker,
            validator=lambda m: _is_valid_phone_id(m.group(0)),
        )

    # 8. Valid IPv4 addresses.
    if "IPV4" in enabled_entities:
        result = _apply_pattern(
            result,
            _IPV4_RE,
            "IPV4",
            tracker,
            validator=lambda m: is_valid_ipv4(m.group(0)),
        )

    return result


# ==============================================================================
# INJECTION & BLOCKED TOPIC SCANNERS
# ==============================================================================
def _scan_prompt_injection(text: str) -> tuple[int, list[str]]:
    if not text:
        return 0, []
    score = 0
    matches: list[str] = []
    for label, weight, pattern in _INJECTION_SIGNALS:
        if pattern.search(text):
            score += weight
            matches.append(label)
    return min(score, 100), matches


def _scan_blocked_topics(text: str, blocked_topics: list[str]) -> str:
    if not text or not blocked_topics:
        return ""
    for topic in blocked_topics:
        clean = topic.strip()
        if not clean:
            continue
        escaped = re.escape(clean)
        prefix = r"\b" if clean[0].isalnum() else ""
        suffix = r"\b" if clean[-1].isalnum() else ""
        if re.search(f"{prefix}{escaped}{suffix}", text, flags=re.IGNORECASE):
            return clean
    return ""


# ==============================================================================
# MESSAGE EXTRACTION & NORMALIZATION
# ==============================================================================
def _normalize_message(msg: Any) -> dict[str, Any]:
    if hasattr(msg, "model_dump"):
        return copy.deepcopy(msg.model_dump())
    if isinstance(msg, dict):
        return copy.deepcopy(msg)
    return {"role": "user", "content": str(msg)}


def _extract_text_parts(content: Any) -> list[str]:
    if isinstance(content, str):
        return [content]
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text" and isinstance(item.get("text"), str):
                parts.append(item["text"])
        return parts
    return [str(content)] if content is not None else []


def _sanitize_content(content: Any, enabled_entities: set[str], tracker: _RedactionTracker) -> Any:
    if isinstance(content, str):
        return _scan_text_pii(content, enabled_entities, tracker)
    if isinstance(content, list):
        sanitized_list: list[Any] = []
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text" and isinstance(item.get("text"), str):
                updated = dict(item)
                updated["text"] = _scan_text_pii(item["text"], enabled_entities, tracker)
                sanitized_list.append(updated)
            else:
                sanitized_list.append(item)
        return sanitized_list
    return content


# ==============================================================================
# PUBLIC ENTRY POINT
# ==============================================================================
def inspect_and_sanitize(
    messages: list[dict[str, Any]],
    policy: GuardrailPolicyModel,
) -> GuardrailResult:
    """Run UU PDP PII detection/redaction, prompt injection defense, and topic filtering."""
    start = time.perf_counter()

    normalized_messages = [_normalize_message(m) for m in messages]
    enabled_entities = {str(e).strip().upper() for e in policy.pii_entities}
    should_redact = policy.pii_action in ("auto_redact", "hard_block")

    tracker = _RedactionTracker(redact_enabled=should_redact)
    sanitized_messages: list[dict[str, Any]] = []
    original_chunks: list[str] = []
    sanitized_chunks: list[str] = []
    untrusted_chunks: list[str] = []

    for msg in normalized_messages:
        role = str(msg.get("role") or "user")
        raw_content = msg.get("content", "")
        orig_parts = _extract_text_parts(raw_content)
        if orig_parts:
            joined_orig = "\n".join(orig_parts)
            original_chunks.append(joined_orig)
            if role != "system":
                untrusted_chunks.append(joined_orig)

        san_content = _sanitize_content(raw_content, enabled_entities, tracker)
        san_msg = dict(msg)
        san_msg["content"] = san_content
        sanitized_messages.append(san_msg)

        san_parts = _extract_text_parts(san_content)
        if san_parts:
            sanitized_chunks.append("\n".join(san_parts))

    original_prompt_text = "\n\n".join(original_chunks)
    sanitized_prompt_text = "\n\n".join(sanitized_chunks)
    untrusted_text = "\n\n".join(untrusted_chunks) if untrusted_chunks else original_prompt_text

    pii_counts = dict(tracker.counts)
    total_pii = sum(pii_counts.values())
    pii_detected = total_pii > 0

    injection_score, injection_matches = _scan_prompt_injection(untrusted_text)
    injection_detected = bool(injection_matches) and injection_score >= policy.injection_threshold

    blocked_topic_match = _scan_blocked_topics(untrusted_text, policy.blocked_topics)
    topic_blocked = bool(blocked_topic_match)

    blocked = False
    block_code = ""
    block_reason = ""

    if policy.pii_action == "hard_block" and pii_detected:
        blocked = True
        block_code = "PII_HARD_BLOCK"
        summary = ", ".join(f"{k}:{v}" for k, v in pii_counts.items())
        block_reason = f"Blocked by UU PDP hard-block policy ({policy.name}): sensitive PII detected ({summary})."
    elif policy.injection_guard and injection_detected:
        blocked = True
        block_code = "PROMPT_INJECTION"
        hits = ", ".join(injection_matches[:4])
        block_reason = (
            f"Blocked by prompt injection firewall (score {injection_score}/100 >= "
            f"threshold {policy.injection_threshold}): matched [{hits}]."
        )
    elif topic_blocked:
        blocked = True
        block_code = "BLOCKED_TOPIC"
        block_reason = f"Blocked by content policy ({policy.name}): restricted topic '{blocked_topic_match}'."

    duration_ms = max(0, int(round((time.perf_counter() - start) * 1000)))

    return GuardrailResult(
        sanitized_messages=sanitized_messages,
        original_prompt_text=original_prompt_text,
        sanitized_prompt_text=sanitized_prompt_text,
        pii_detected=pii_detected,
        pii_counts=pii_counts,
        total_pii=total_pii,
        injection_detected=injection_detected,
        injection_score=injection_score,
        injection_matches=injection_matches,
        topic_blocked=topic_blocked,
        blocked_topic_match=blocked_topic_match,
        blocked=blocked,
        block_code=block_code,
        block_reason=block_reason,
        duration_ms=duration_ms,
    )
