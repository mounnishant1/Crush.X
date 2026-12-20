"""Entry point: python tools/serve.py [--port 8099]"""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from aurax.serving.server import serve

if __name__ == "__main__":
    port = 8099
    for i, arg in enumerate(sys.argv):
        if arg == "--port" and i + 1 < len(sys.argv):
            port = int(sys.argv[i + 1])
    serve(host="0.0.0.0", port=port)
