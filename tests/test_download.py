"""Real HTTPX streaming boundaries: resume prefixes and explicit pull outcome."""

import asyncio
import hashlib
import json
import os

import httpx
import pytest
from fastapi.testclient import TestClient

from texada.core import download


class Stream(httpx.AsyncByteStream):
    def __init__(self, chunks, *, error=None, waiting=None):
        self.chunks, self.error, self.waiting = chunks, error, waiting
        self.closed = False

    async def __aiter__(self):
        for chunk in self.chunks:
            yield chunk
        if self.error:
            raise self.error
        if self.waiting:
            self.waiting.set()
            await asyncio.Event().wait()

    async def aclose(self):
        self.closed = True


@pytest.fixture
def payload(monkeypatch):
    value = b"0123456789abcdef"
    digest = hashlib.sha256(value).hexdigest()
    for role, (repo, files) in download.MODEL_CATALOG.items():
        monkeypatch.setitem(
            download.MODEL_CATALOG,
            role,
            (repo, [download.ModelFile(f.local_name, f.remote_name, digest) for f in files]),
        )
    return value


def factory(handler):
    return lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler))


def part(tmp_path):
    return tmp_path / (download.TEXT_MODEL_FILE + ".part")


@pytest.mark.parametrize("interrupted", [True, False], ids=["read-error", "short-eof"])
async def test_interrupted_httpx_prefix_is_resumed_and_published_only_after_pin(
    tmp_path,
    payload,
    interrupted,
):
    requests = []

    def handler(request):
        requests.append(request)
        if len(requests) == 1:
            return httpx.Response(
                200,
                headers={"Content-Length": str(len(payload))},
                stream=Stream(
                    [payload[:3], payload[3:7]],
                    error=httpx.ReadError("link dropped") if interrupted else None,
                ),
            )
        assert request.headers["Range"] == "bytes=7-"
        return httpx.Response(
            206,
            headers={"Content-Range": "bytes 7-15/16", "Content-Length": "9"},
            stream=Stream([payload[7:]]),
        )

    first = [
        event
        async for event in download.download_model(
            "text", tmp_path, client_factory=factory(handler)
        )
    ]
    assert first[-1]["error"] and not first[-1]["done"]
    assert part(tmp_path).read_bytes() == payload[:7]
    assert not (tmp_path / download.TEXT_MODEL_FILE).exists()
    second = [
        event
        async for event in download.download_model(
            "text", tmp_path, client_factory=factory(handler)
        )
    ]
    assert len(requests) == 2 and "Range" not in requests[0].headers
    assert second[-1]["done"] and second[-1]["resumed"] and second[-1]["error"] is None
    assert (tmp_path / download.TEXT_MODEL_FILE).read_bytes() == payload
    assert not part(tmp_path).exists()


@pytest.mark.parametrize("headers", [{}, {"Content-Length": "16"}])
async def test_hash_mismatch_never_publishes_or_retains_corrupt_prefix(tmp_path, payload, headers):
    events = [
        event
        async for event in download.download_model(
            "text",
            tmp_path,
            client_factory=factory(
                lambda _: httpx.Response(200, headers=headers, stream=Stream([b"x" * len(payload)]))
            ),
        )
    ]
    assert "校验" in events[-1]["error"]
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize("ranged", [False, True])
async def test_overlong_response_discards_partial_before_error(tmp_path, payload, ranged):
    if ranged:
        part(tmp_path).write_bytes(payload[:7])
    headers = (
        {"Content-Range": "bytes 7-15/16", "Content-Length": "9"}
        if ranged
        else {"Content-Length": "16"}
    )
    response = httpx.Response(
        206 if ranged else 200,
        headers=headers,
        stream=Stream([payload[7:] if ranged else payload, b"extra"]),
    )
    events = [
        event
        async for event in download.download_model(
            "text", tmp_path, client_factory=factory(lambda _: response)
        )
    ]
    assert "超过" in events[-1]["error"]
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize(
    "content_range,length",
    [
        ("bytes 8-15/16", "8"),
        ("bytes 7-16/16", "10"),
        ("bytes 7-6/16", "0"),
        ("bytes 7-15/0", "9"),
        ("bytes 7-15/16", "8"),
        ("not a range", "9"),
    ],
)
async def test_invalid_range_is_discarded_even_when_full_retry_is_interrupted(
    tmp_path,
    payload,
    content_range,
    length,
):
    part(tmp_path).write_bytes(payload[:7])
    requests = []

    def handler(request):
        requests.append(request)
        if len(requests) == 1:
            return httpx.Response(
                206,
                headers={"Content-Range": content_range, "Content-Length": length},
                stream=Stream([b"untrusted"]),
            )
        assert "Range" not in request.headers
        raise httpx.ConnectError("full retry unavailable")

    events = [
        event
        async for event in download.download_model(
            "text", tmp_path, client_factory=factory(handler)
        )
    ]
    assert len(requests) == 2 and events[-1]["error"]
    assert not list(tmp_path.iterdir())


async def test_cancellation_preserves_prefix_and_does_not_emit_terminal(
    tmp_path, payload, monkeypatch
):
    waiting = asyncio.Event()
    stream = Stream([payload[:5]], waiting=waiting)
    monkeypatch.setattr(
        download,
        "_default_client_factory",
        factory(lambda _: httpx.Response(200, headers={"Content-Length": "16"}, stream=stream)),
    )
    events = []

    async def consume():
        async for event in download.download_all(tmp_path):
            events.append(event)

    task = asyncio.create_task(consume())
    await asyncio.wait_for(waiting.wait(), timeout=2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert stream.closed and part(tmp_path).read_bytes() == payload[:5]
    assert not (tmp_path / download.TEXT_MODEL_FILE).exists()
    assert events and not any(event.get("all_done") for event in events)


async def test_closing_consumer_after_progress_closes_stream_and_keeps_prefix(
    tmp_path,
    payload,
    monkeypatch,
):
    stream = Stream([payload[:5], payload[5:]])
    monkeypatch.setattr(
        download,
        "_default_client_factory",
        factory(lambda _: httpx.Response(200, headers={"Content-Length": "16"}, stream=stream)),
    )
    events = download.download_all(tmp_path)
    first = await anext(events)
    assert first["received"] == 5 and not first.get("all_done")
    await events.aclose()
    assert stream.closed and part(tmp_path).read_bytes() == payload[:5]
    assert not (tmp_path / download.TEXT_MODEL_FILE).exists()


@pytest.mark.parametrize("cached", [False, True], ids=["real-httpx-download", "all-cached"])
async def test_all_roles_have_one_success_terminal_after_every_file(
    tmp_path, payload, monkeypatch, cached
):
    requests = []

    def handler(request):
        requests.append(request)
        return httpx.Response(200, headers={"Content-Length": "16"}, stream=Stream([payload]))

    if cached:
        for name in (download.TEXT_MODEL_FILE, download.VISION_MMPROJ_FILE):
            (tmp_path / name).write_bytes(payload)
    monkeypatch.setattr(download, "_default_client_factory", factory(handler))
    events = [event async for event in download.download_all(tmp_path)]
    assert events[-1] == {"all_done": True, "success": True}
    assert sum(bool(event.get("all_done")) for event in events) == 1
    assert len([event for event in events if event.get("done")]) == 3
    assert len(requests) == (0 if cached else 2)
    assert all(
        (tmp_path / name).read_bytes() == payload
        for name in (download.TEXT_MODEL_FILE, download.VISION_MMPROJ_FILE)
    )


async def test_file_error_short_circuits_roles_and_preserves_terminal_error(
    tmp_path, payload, monkeypatch
):
    requests = []

    def handler(request):
        requests.append(request)
        return httpx.Response(503, stream=Stream([]))

    monkeypatch.setattr(download, "_default_client_factory", factory(handler))
    events = [event async for event in download.download_all(tmp_path)]
    assert len(requests) == 1 and len(events) == 2
    assert events[0]["role"] == "text" and events[0]["error"]
    assert events[-1] == {"all_done": True, "success": False, "error": events[0]["error"]}


async def test_client_initialization_failure_is_explicit_terminal(tmp_path, monkeypatch):
    def fail():
        raise RuntimeError("client unavailable")

    monkeypatch.setattr(download, "_default_client_factory", fail)
    events = [event async for event in download.download_all(tmp_path)]
    assert events == [
        {"all_done": True, "success": False, "error": "RuntimeError: client unavailable"}
    ]


def test_installed_api_contract_serializes_terminal_as_final_ndjson(tmp_path, payload, monkeypatch):
    from texada.api import create_app
    from texada.config import TeXadaConfig

    monkeypatch.setattr(
        download,
        "_default_client_factory",
        factory(
            lambda _: httpx.Response(
                200, headers={"Content-Length": "16"}, stream=Stream([payload])
            )
        ),
    )
    with TestClient(create_app(TeXadaConfig(data_dir=tmp_path, backend="llama_server"))) as client:
        response = client.post("/api/llama/pull", json={"mirror": False})
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/x-ndjson")
    events = [json.loads(line) for line in response.text.splitlines()]
    assert events[-1] == {"all_done": True, "success": True}
    assert sum(bool(event.get("all_done")) for event in events) == 1


@pytest.mark.parametrize("mirror", [True, False])
async def test_connect_error_identifies_host_and_next_action(tmp_path, mirror):
    def fail(request):
        raise httpx.ConnectError("", request=request)

    events = [
        e async for e in download.download_model(
            "text", tmp_path, mirror=mirror, client_factory=factory(fail)
        )
    ]
    message = events[-1]["error"]
    assert "ConnectError" in message and "代理" in message
    assert ("hf-mirror.com" if mirror else "huggingface.co") in message
    assert ("关闭镜像" if mirror else "启用") in message


def clear_proxies(monkeypatch):
    # An inherited NO_PROXY=* would bypass the proxy under test.
    for name in list(os.environ):
        if name.lower().endswith("_proxy"):
            monkeypatch.delenv(name)


async def test_proxy_configuration_is_honored_without_echoing_credentials(tmp_path, monkeypatch):
    clear_proxies(monkeypatch)
    monkeypatch.setattr(download, "HF_BASE", "https://127.0.0.1:1")
    monkeypatch.setenv("https_proxy", "invalid://secret:private@proxy.test")
    events = [e async for e in download.download_all(tmp_path)]
    assert events[-1]["success"] is False
    assert "无法初始化下载客户端" in events[-1]["error"]
    assert "private" not in str(events)


def test_mirror_preference_survives_restart_and_explicit_false_overrides(tmp_path, monkeypatch):
    from texada.api import create_app
    from texada.config import TeXadaConfig

    calls = []

    async def record(dest_dir, *, mirror):
        calls.append(mirror)
        yield {"all_done": True, "success": True}

    monkeypatch.setattr("texada.api.download_all", record)
    settings = "/api/settings/backend"
    with TestClient(create_app(TeXadaConfig(data_dir=tmp_path))) as client:
        assert client.get(settings).json()["hf_mirror"] is False
        assert client.post(settings, json={"hf_mirror": True}).json()["hf_mirror"] is True
    assert json.loads((tmp_path / "config.json").read_text())["hf_mirror"] is True
    with TestClient(create_app(TeXadaConfig(data_dir=tmp_path))) as client:
        assert client.get(settings).json()["hf_mirror"] is True
        for payload in ({}, {"mirror": False}, {"mirror": True}):
            assert client.post("/api/llama/pull", json=payload).status_code == 200
    assert calls == [True, False, True]


@pytest.mark.parametrize(
    "host",
    ["http://127.0.0.1:8080", "127.0.0.1:8080", "http://127.0.0.1:8080/v1/"],
)
def test_switching_only_download_source_leaves_running_service_alone(tmp_path, monkeypatch, host):
    from unittest.mock import AsyncMock

    from texada.api import create_app
    from texada.config import TeXadaConfig

    stop = AsyncMock()
    monkeypatch.setattr("texada.api.LlamaServerManager.stop", stop)
    with TestClient(create_app(TeXadaConfig(data_dir=tmp_path))) as client:
        settings = "/api/settings/backend"
        current = client.get(settings).json()
        draft = {key: current[key] for key in (
            "backend", "llama_server_host", "llama_server_binary", "llama_models_dir",
            "inference_timeout_seconds", "api_request_timeout_seconds",
        )}
        draft["llama_server_host"] = host
        for mirror in (True, False):
            saved = client.post(settings, json={**draft, "hf_mirror": mirror}).json()
            assert saved["hf_mirror"] is mirror
            assert saved["llama_server_host"] == current["llama_server_host"]
        stop.assert_not_awaited()
        changed = {**draft, "hf_mirror": True, "llama_models_dir": str(tmp_path / "other")}
        assert client.post(settings, json=changed).json()["hf_mirror"]
        stop.assert_awaited_once()


def test_new_host_stops_service_once_then_raw_form_can_toggle_mirror(tmp_path, monkeypatch):
    from unittest.mock import AsyncMock

    from texada.api import create_app
    from texada.config import TeXadaConfig

    stop = AsyncMock()
    monkeypatch.setattr("texada.api.LlamaServerManager.stop", stop)
    settings = "/api/settings/backend"
    draft = {"llama_server_host": "127.0.0.1:8081/v1"}
    with TestClient(create_app(TeXadaConfig(data_dir=tmp_path))) as client:
        for mirror in (False, True):
            saved = client.post(settings, json={**draft, "hf_mirror": mirror}).json()
            assert saved["llama_server_host"] == "http://127.0.0.1:8081"
            assert saved["hf_mirror"] is mirror
            stop.assert_awaited_once()
    restored = TeXadaConfig(data_dir=tmp_path)
    assert restored.llama_server_host == "http://127.0.0.1:8081"
    assert restored.hf_mirror is True


def test_loopback_proxy_and_saved_mirror_retry(tmp_path, payload, monkeypatch):
    """Real HTTPX proxy traffic, with no external destination even on a regression."""
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from threading import Thread

    from texada.api import create_app
    from texada.config import TeXadaConfig

    requests = []

    class Proxy(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_CONNECT(self):
            requests.append(("CONNECT", self.path))
            self.send_error(502)

        def do_GET(self):
            requests.append(("GET", self.path))
            self.send_response(200)
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    def pull(client):
        response = client.post("/api/llama/pull", json={})
        assert response.status_code == 200
        events = [json.loads(line) for line in response.text.splitlines()]
        assert sum(event.get("all_done", False) for event in events) == 1
        return events[-1]

    clear_proxies(monkeypatch)
    with ThreadingHTTPServer(("127.0.0.1", 0), Proxy) as proxy:
        host = f"127.0.0.1:{proxy.server_port}"
        for key in ("HTTP_PROXY", "HTTPS_PROXY"):
            monkeypatch.setenv(key, f"http://{host}")
        monkeypatch.setattr(download, "HF_BASE", f"https://{host}")
        monkeypatch.setattr(download, "HF_MIRROR_BASE", f"http://{host}/mirror")
        thread = Thread(target=proxy.serve_forever, args=(0.05,), daemon=True)
        thread.start()
        try:
            with TestClient(create_app(TeXadaConfig(data_dir=tmp_path))) as client:
                failed = pull(client)
                assert failed["success"] is False and "ProxyError" in failed["error"]
                assert requests == [("CONNECT", host)]
                assert not list((tmp_path / "models").glob("*.gguf"))
                saved = client.post("/api/settings/backend", json={"hf_mirror": True})
                assert saved.json()["hf_mirror"] is True
            with TestClient(create_app(TeXadaConfig(data_dir=tmp_path))) as client:
                assert pull(client) == {"all_done": True, "success": True}
        finally:
            proxy.shutdown()
            thread.join()

    repo, files = download.MODEL_CATALOG["vision"]
    base = f"{download.HF_MIRROR_BASE}/{repo}/resolve/{download.MODEL_REVISION}"
    assert requests[1:] == [("GET", f"{base}/{f.remote_name}") for f in files]
    models = tmp_path / "models"
    assert not list(models.glob("*.part"))
    for spec in files:
        assert hashlib.sha256((models / spec.local_name).read_bytes()).hexdigest() == spec.sha256
