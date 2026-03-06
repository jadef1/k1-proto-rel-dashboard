#!/usr/bin/env python3
from __future__ import annotations

import argparse
import base64
import json
import os
import posixpath
import re
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock


DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token"
GOOGLE_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly"
_TOKEN_CACHE_LOCK = Lock()
_TOKEN_CACHE: dict[str, object] = {
    "access_token": "",
    "expires_at": 0.0,
    "client_email": "",
}


def parse_google_sheet_ref(raw_url: str) -> tuple[str, str] | None:
    try:
        parsed = urllib.parse.urlparse(raw_url)
    except Exception:
        return None

    if "docs.google.com" not in parsed.netloc:
        return None

    match = re.search(r"/spreadsheets/d/([a-zA-Z0-9\-_]+)", parsed.path)
    if not match:
        return None

    spreadsheet_id = match.group(1)
    query = urllib.parse.parse_qs(parsed.query)
    gid_from_query = query.get("gid", [""])[0]
    gid_from_hash = parsed.fragment[4:] if parsed.fragment.startswith("gid=") else ""
    gid = gid_from_query or gid_from_hash or "0"
    return spreadsheet_id, gid


def to_csv_url(raw_url: str) -> str:
    sheet_ref = parse_google_sheet_ref(raw_url)
    if not sheet_ref:
        return raw_url
    spreadsheet_id, gid = sheet_ref
    return (
        f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/export?"
        f"format=csv&gid={urllib.parse.quote(gid)}"
    )


def to_gviz_csv_url(raw_url: str) -> str | None:
    sheet_ref = parse_google_sheet_ref(raw_url)
    if not sheet_ref:
        return None
    spreadsheet_id, gid = sheet_ref
    return (
        f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/gviz/tq?"
        f"tqx=out:csv&gid={urllib.parse.quote(gid)}"
    )


def to_published_csv_url(raw_url: str) -> str | None:
    sheet_ref = parse_google_sheet_ref(raw_url)
    if not sheet_ref:
        return None
    spreadsheet_id, gid = sheet_ref
    return (
        f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/pub?"
        f"gid={urllib.parse.quote(gid)}&single=true&output=csv"
    )


def fetch_url_bytes(url: str, access_token: str | None = None) -> tuple[str, bytes]:
    headers = {"User-Agent": "ReliabilityDashboard/1.0"}
    if access_token:
        headers["Authorization"] = f"Bearer {access_token}"

    request = urllib.request.Request(
        url,
        headers=headers,
    )
    with urllib.request.urlopen(request, timeout=15) as response:
        content_type = response.headers.get("Content-Type", "")
        body = response.read()
    return content_type, body


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def load_service_account_config() -> tuple[dict[str, str] | None, str | None]:
    env_json = os.environ.get("GOOGLE_SERVICE_ACCOUNT_JSON", "").strip()
    env_file = os.environ.get("GOOGLE_SERVICE_ACCOUNT_FILE", "").strip()
    app_default = os.environ.get("GOOGLE_APPLICATION_CREDENTIALS", "").strip()

    raw = ""
    source = ""
    if env_json:
        if env_json.startswith("{"):
            raw = env_json
            source = "GOOGLE_SERVICE_ACCOUNT_JSON"
        elif os.path.exists(env_json):
            source = f"file from GOOGLE_SERVICE_ACCOUNT_JSON: {env_json}"
            with open(env_json, "r", encoding="utf-8") as handle:
                raw = handle.read()
        else:
            return None, "GOOGLE_SERVICE_ACCOUNT_JSON is set but is not valid JSON or an existing file path."
    elif env_file:
        if not os.path.exists(env_file):
            return None, f"GOOGLE_SERVICE_ACCOUNT_FILE points to missing file: {env_file}"
        source = f"GOOGLE_SERVICE_ACCOUNT_FILE: {env_file}"
        with open(env_file, "r", encoding="utf-8") as handle:
            raw = handle.read()
    elif app_default:
        if not os.path.exists(app_default):
            return None, f"GOOGLE_APPLICATION_CREDENTIALS points to missing file: {app_default}"
        source = f"GOOGLE_APPLICATION_CREDENTIALS: {app_default}"
        with open(app_default, "r", encoding="utf-8") as handle:
            raw = handle.read()
    else:
        return None, None

    try:
        config = json.loads(raw)
    except Exception as exc:
        return None, f"Unable to parse service account JSON from {source}: {exc}"

    if "client_email" not in config or "private_key" not in config:
        return None, "Service account JSON is missing required fields: client_email/private_key."

    return {
        "client_email": str(config["client_email"]),
        "private_key": str(config["private_key"]),
        "token_uri": str(config.get("token_uri") or DEFAULT_TOKEN_URI),
    }, None


def sign_rs256_with_openssl(message: bytes, private_key_pem: str) -> bytes:
    key_file = tempfile.NamedTemporaryFile("w", delete=False, encoding="utf-8")
    try:
        key_file.write(private_key_pem)
        key_file.flush()
        key_file.close()

        proc = subprocess.run(
            ["openssl", "dgst", "-sha256", "-sign", key_file.name],
            input=message,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        if proc.returncode != 0:
            stderr = proc.stderr.decode("utf-8", "replace").strip()
            raise RuntimeError(f"OpenSSL sign failed: {stderr or 'unknown error'}")

        return proc.stdout
    finally:
        try:
            os.remove(key_file.name)
        except OSError:
            pass


def make_service_account_jwt(config: dict[str, str]) -> str:
    iat = int(time.time())
    exp = iat + 3500

    header = {"alg": "RS256", "typ": "JWT"}
    payload = {
        "iss": config["client_email"],
        "scope": GOOGLE_SCOPE,
        "aud": config["token_uri"],
        "iat": iat,
        "exp": exp,
    }

    encoded_header = b64url(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    encoded_payload = b64url(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{encoded_header}.{encoded_payload}".encode("utf-8")
    signature = sign_rs256_with_openssl(signing_input, config["private_key"])
    encoded_signature = b64url(signature)
    return f"{encoded_header}.{encoded_payload}.{encoded_signature}"


def get_service_account_access_token(config: dict[str, str]) -> str:
    client_email = config["client_email"]
    now = time.time()

    with _TOKEN_CACHE_LOCK:
        cached_email = str(_TOKEN_CACHE.get("client_email") or "")
        cached_token = str(_TOKEN_CACHE.get("access_token") or "")
        cached_expiry = float(_TOKEN_CACHE.get("expires_at") or 0.0)
        if cached_email == client_email and cached_token and cached_expiry - 60 > now:
            return cached_token

    assertion = make_service_account_jwt(config)
    post_data = urllib.parse.urlencode(
        {
            "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
            "assertion": assertion,
        }
    ).encode("utf-8")
    request = urllib.request.Request(
        config["token_uri"],
        data=post_data,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )

    with urllib.request.urlopen(request, timeout=15) as response:
        token_payload = json.loads(response.read().decode("utf-8"))

    access_token = str(token_payload.get("access_token") or "")
    expires_in = int(token_payload.get("expires_in") or 3600)
    if not access_token:
        raise RuntimeError("OAuth token response did not include access_token.")

    with _TOKEN_CACHE_LOCK:
        _TOKEN_CACHE["client_email"] = client_email
        _TOKEN_CACHE["access_token"] = access_token
        _TOKEN_CACHE["expires_at"] = time.time() + expires_in

    return access_token


class DashboardHandler(SimpleHTTPRequestHandler):
    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/sheet":
            self.handle_sheet_proxy(parsed)
            return
        super().do_GET()

    def handle_sheet_proxy(self, parsed: urllib.parse.ParseResult) -> None:
        query = urllib.parse.parse_qs(parsed.query)
        raw_url = query.get("url", [""])[0].strip()
        if not raw_url:
            self.respond_json({"error": "Missing url query parameter."}, HTTPStatus.BAD_REQUEST)
            return

        targets = [to_csv_url(raw_url)]
        published_target = to_published_csv_url(raw_url)
        if published_target and published_target not in targets:
            targets.append(published_target)
        gviz_target = to_gviz_csv_url(raw_url)
        if gviz_target and gviz_target not in targets:
            targets.append(gviz_target)

        public_errors: list[str] = []
        auth_errors: list[str] = []
        html_response_seen = False

        def try_targets(access_token: str | None, errors: list[str]) -> tuple[str, bytes] | None:
            nonlocal html_response_seen
            for target in targets:
                try:
                    content_type, body = fetch_url_bytes(target, access_token=access_token)
                except Exception as exc:
                    errors.append(f"{target} -> {exc}")
                    continue

                text_preview = body[:200].decode("utf-8", "ignore").lstrip().lower()
                if text_preview.startswith("<!doctype html") or text_preview.startswith("<html"):
                    html_response_seen = True
                    errors.append(f"{target} -> HTML response")
                    continue

                return content_type, body

            return None

        result = try_targets(None, public_errors)
        if not result:
            config, config_error = load_service_account_config()
            if config_error:
                auth_errors.append(f"service-account config error: {config_error}")
            elif config:
                try:
                    token = get_service_account_access_token(config)
                    result = try_targets(token, auth_errors)
                except Exception as exc:
                    auth_errors.append(f"service-account auth failed: {exc}")

        if result:
            content_type, body = result
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", content_type or "text/csv; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if html_response_seen and not auth_errors:
            self.respond_json(
                {
                    "error": (
                        "Sheet returned HTML instead of CSV. "
                        "Set Google sharing to 'Anyone with the link can view' or configure service-account auth."
                    )
                },
                HTTPStatus.BAD_GATEWAY,
            )
            return

        details = public_errors + auth_errors
        detail_text = "; ".join(details[:4]) if details else "no additional diagnostics"

        self.respond_json(
            {
                "error": (
                    "Unable to fetch sheet after public and authenticated attempts. "
                    f"Details: {detail_text}. "
                    "For private sheets, set GOOGLE_SERVICE_ACCOUNT_FILE and share the sheet with that service account email."
                )
            },
            HTTPStatus.BAD_GATEWAY,
        )

    def respond_json(self, payload: dict[str, str], status: HTTPStatus) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    # Keep static file serving rooted in the working directory.
    def translate_path(self, path: str) -> str:
        path = path.split("?", 1)[0]
        path = path.split("#", 1)[0]
        path = posixpath.normpath(urllib.parse.unquote(path))
        words = [word for word in path.split("/") if word]
        local_path = os.getcwd()
        for word in words:
            if os.path.dirname(word) or word in {".", ".."}:
                continue
            local_path = os.path.join(local_path, word)
        return local_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Serve dashboard + Google Sheet proxy")
    parser.add_argument("--host", default=os.environ.get("HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "4173")))
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), DashboardHandler)
    print(f"Serving dashboard on http://{args.host}:{args.port}")
    server.serve_forever()


if __name__ == "__main__":
    main()
