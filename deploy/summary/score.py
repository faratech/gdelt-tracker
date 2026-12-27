"""Private, CPU-only sentence similarity service for GDELT's extractive summaries."""
import hmac
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

ort.disable_telemetry_events()
MODEL = "paraphrase-multilingual-MiniLM-L12-v2"
ROOT = Path(__file__).resolve().parent / "multilingual"
TOKEN = (Path(os.environ["CREDENTIALS_DIRECTORY"]) / "api-key").read_bytes().strip()
if not TOKEN:
    raise RuntimeError("Missing local inference credential")

tokenizer = Tokenizer.from_file(str(ROOT / "tokenizer.json"))
tokenizer.enable_padding(pad_id=tokenizer.token_to_id("<pad>"))
tokenizer.enable_truncation(max_length=128)
options = ort.SessionOptions()
options.intra_op_num_threads = 2
options.inter_op_num_threads = 1
options.add_session_config_entry("session.intra_op.allow_spinning", "0")
session = ort.InferenceSession(str(ROOT / "model_qint8_arm64.onnx"), sess_options=options,
                               providers=["CPUExecutionProvider"])


def similarity(texts):
    # Mean pool the non-padding tokens, then take pairwise cosine similarity.
    enc = tokenizer.encode_batch(texts)
    inputs = {
        "input_ids": np.array([e.ids for e in enc], dtype=np.int64),
        "attention_mask": np.array([e.attention_mask for e in enc], dtype=np.int64),
        "token_type_ids": np.array([e.type_ids for e in enc], dtype=np.int64),
    }
    tokens = session.run(["last_hidden_state"], inputs)[0]
    mask = inputs["attention_mask"][:, :, None].astype(np.float32)
    vectors = (tokens * mask).sum(axis=1) / mask.sum(axis=1)
    vectors /= np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-9)
    return (vectors @ vectors.T).clip(-1, 1).astype(float).round(5).tolist()


class Handler(BaseHTTPRequestHandler):
    timeout = 5

    def log_message(self, *args):
        # Headlines, addresses and credentials never go to the journal.
        pass

    def respond(self, status, payload):
        data = json.dumps(payload, allow_nan=False, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            self.respond(200, {"status": "ok"})
        else:
            self.respond(404, {})

    def do_POST(self):
        if self.path != "/similarity":
            return self.respond(404, {})
        if not hmac.compare_digest(self.headers.get("Authorization", "").encode(), b"Bearer " + TOKEN):
            return self.respond(401, {})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 65536:
                return self.respond(413, {})
            item = json.loads(self.rfile.read(length))
            texts = item["input"]
            if (item["model"] != MODEL or not isinstance(texts, list) or not 1 <= len(texts) <= 24
                    or not all(isinstance(t, str) and 0 < len(t) <= 500 for t in texts)):
                return self.respond(400, {})
        except (KeyError, TypeError, ValueError):
            return self.respond(400, {})
        self.respond(200, {"scores": similarity(texts)})


if __name__ == "__main__":
    similarity(["News coverage"])
    HTTPServer(("127.0.0.1", 8796), Handler).serve_forever()
