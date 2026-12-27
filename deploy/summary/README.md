# Free local summaries

This optional service runs on the same host as the tracker. The tracker sends up to eight public headlines and two sentences per report to a multilingual sentence transformer. The service returns only a matrix of cosine similarities. The tracker selects representative passages with minimal repetition, keeps the publisher's wording and links each point to the exact report. It cannot determine whether a report is true. Publishers can disagree, especially on developing stories.

The example service uses the ARM64 quantized ONNX release of [paraphrase-multilingual-MiniLM-L12-v2](https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2/tree/e8f8c211226b894fcb81acc59f3b34ba3efd5f42) under Apache 2.0. The model and Python packages are separate from the Node application. The service runs without outbound network access and has no usage-based API fee.

## Installation on Linux ARM64

Run these commands from the checkout as root on a systemd host with Python 3.14 and `uv`. The installer for the tracker itself is [one directory up](../install.sh). Install the local service separately if you want extractive summaries. Reserve loopback port 8796.

```bash
set -eu
base=/opt/gdelt-tracker/inference
install -d -m 755 "$base/multilingual"
uv venv --python /usr/bin/python3.14 "$base/runtime"
uv pip install --python "$base/runtime/bin/python" --only-binary=:all: -r deploy/summary/requirements.txt
repo=https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2/resolve/e8f8c211226b894fcb81acc59f3b34ba3efd5f42
(
  cd "$base/multilingual"
  curl -fsSL "$repo/onnx/model_qint8_arm64.onnx" -o model_qint8_arm64.onnx
  curl -fsSL "$repo/tokenizer.json" -o tokenizer.json
  sha256sum -c <<'CHECK'
783fea82d71a58179b830a4dbd2d58447e640609e98eedf9ffa12622d375a672  model_qint8_arm64.onnx
2c3387be76557bd40970cec13153b3bbf80407865484b209e655e5e4729076b8  tokenizer.json
CHECK
)
install -m 644 deploy/summary/score.py "$base/score.py"
install -m 644 deploy/summary/gdelt-inference.service /etc/systemd/system/
if [ ! -s /etc/gdelt-tracker.inference-key ]; then
  (umask 077 && openssl rand -hex 32 > /etc/gdelt-tracker.inference-key)
fi
systemctl daemon-reload
systemctl enable --now gdelt-inference
curl -fsS --retry 6 --retry-connrefused --retry-delay 1 http://127.0.0.1:8796/health
```

Keep `/etc/gdelt-tracker.env` readable only by root. Preserve the other settings. Set `SUMMARY_API_KEY` to the contents of `/etc/gdelt-tracker.inference-key` and add the following entries.

```ini
SUMMARY_MODE=extractive
SUMMARY_URL=http://127.0.0.1:8796/similarity
SUMMARY_MODEL=paraphrase-multilingual-MiniLM-L12-v2
```

Restart `gdelt-tracker` and check `/api/status` for `summaries` and `localSummaries`. Test the **AI summary** button on a story with several publishers. To disable AI, remove all four `SUMMARY_` settings and restart the tracker. The archive remains available when the model is offline.
