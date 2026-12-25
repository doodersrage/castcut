"""The voice engine loads its default model from a fixed Hub revision (server.py, load_model).

Standard library only: huggingface_hub, qwen_tts and torch are stand-ins put in sys.modules, so
this runs anywhere (CI: `python -m unittest discover -s addons/voice/tests`) and downloads nothing.
"""

import importlib.util
import os
import sys
import types
import unittest
from unittest import mock

SERVER = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "server.py")
PINNED = "fd4b254389122332181a7c3db7f27e918eec64e3"
SNAPSHOT = "/cache/models--Qwen--Qwen3-TTS-12Hz-1.7B-Base/snapshots/" + PINNED


class Stubs:
    """Stand-ins for torch, qwen_tts and huggingface_hub that record what the loader asked for."""

    def __init__(self, snapshot_error=None):
        self.snapshot_calls = []
        self.loaded_from = []
        stubs = self

        def snapshot_download(repo_id, revision=None, **kwargs):
            stubs.snapshot_calls.append((repo_id, revision))
            if snapshot_error:
                raise snapshot_error
            return SNAPSHOT

        class Qwen3TTSModel:
            @classmethod
            def from_pretrained(cls, source, **kwargs):
                stubs.loaded_from.append((source, kwargs))
                return cls()

        hub = types.ModuleType("huggingface_hub")
        hub.snapshot_download = snapshot_download
        qwen = types.ModuleType("qwen_tts")
        qwen.Qwen3TTSModel = Qwen3TTSModel
        torch = types.ModuleType("torch")
        torch.cuda = types.SimpleNamespace(is_available=lambda: False)
        torch.bfloat16 = "bfloat16"
        torch.float32 = "float32"
        self.modules = {"huggingface_hub": hub, "qwen_tts": qwen, "torch": torch}


def load_server(env):
    """A fresh copy of server.py, its module-level settings read under `env`."""
    clean = {k: v for k, v in os.environ.items() if not k.startswith("VOICE_ENGINE_")}
    with mock.patch.dict(os.environ, {**clean, **env}, clear=True):
        spec = importlib.util.spec_from_file_location("voice_server_under_test", SERVER)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    return module


class ModelRevisionTest(unittest.TestCase):
    def run_load(self, env, stubs):
        server = load_server(env)
        with mock.patch.dict(sys.modules, stubs.modules), mock.patch("builtins.print"):
            server.load_model()
        return server

    def test_default_model_is_fetched_at_the_pinned_revision(self):
        stubs = Stubs()
        self.run_load({}, stubs)
        self.assertEqual(stubs.snapshot_calls, [("Qwen/Qwen3-TTS-12Hz-1.7B-Base", PINNED)])

    def test_default_model_loads_from_the_snapshot_folder_not_the_repo_id(self):
        stubs = Stubs()
        self.run_load({}, stubs)
        self.assertEqual([source for source, _ in stubs.loaded_from], [SNAPSHOT])

    def test_override_model_loads_as_named_with_no_revision_forced(self):
        stubs = Stubs()
        self.run_load({"VOICE_ENGINE_MODEL": "someone/other-tts"}, stubs)
        self.assertEqual(stubs.snapshot_calls, [])
        self.assertEqual([source for source, _ in stubs.loaded_from], ["someone/other-tts"])

    def test_override_model_with_its_own_revision_loads_that_snapshot(self):
        stubs = Stubs()
        self.run_load({"VOICE_ENGINE_MODEL": "someone/other-tts", "VOICE_ENGINE_REVISION": "abc123"}, stubs)
        self.assertEqual(stubs.snapshot_calls, [("someone/other-tts", "abc123")])
        self.assertEqual([source for source, _ in stubs.loaded_from], [SNAPSHOT])

    def test_a_failed_pinned_fetch_is_an_error_not_a_load_from_main(self):
        stubs = Stubs(snapshot_error=OSError("offline"))
        server = load_server({})
        with mock.patch.dict(sys.modules, stubs.modules), mock.patch("builtins.print"):
            with self.assertRaises(Exception) as caught:
                server.load_model()
        self.assertEqual(stubs.loaded_from, [])
        self.assertIn(PINNED, str(caught.exception))

    def test_health_names_the_model_and_revision(self):
        server = load_server({})
        self.assertEqual((server.MODEL_ID, server.REVISION), ("Qwen/Qwen3-TTS-12Hz-1.7B-Base", PINNED))
        sent = {}
        handler = server.Handler.__new__(server.Handler)
        handler.path = "/health"
        handler._json = lambda status, payload: sent.update(status=status, payload=payload)
        handler.do_GET()
        self.assertEqual(sent["payload"]["model"], "Qwen/Qwen3-TTS-12Hz-1.7B-Base")
        self.assertEqual(sent["payload"]["revision"], PINNED)


if __name__ == "__main__":
    unittest.main()
