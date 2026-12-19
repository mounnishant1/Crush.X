import json
from pathlib import Path
from aurax.serving.model_registry import ModelRegistry
from aurax.utils import sha256_file, read_json
reg = ModelRegistry()
if "R166-cpu-r5-router" in reg.payload["versions"]:
    print("already registered"); raise SystemExit
run_dir = Path("artifacts/router/R166-cpu-r5")
man = read_json(run_dir / "MANIFEST.json")
artifact = run_dir / "capability" / "model.joblib"
reg.register("R166-cpu-r5-router", "cpu_router", str(artifact), sha256_file(artifact),
             dataset_version=man["dataset"]["version"], run_id="R166-cpu-r5",
             metrics={k: {"accuracy": v["test_accuracy"], "macro_f1": v["test_macro_f1"]}
                      for k, v in man["results"].items()},
             promotable=bool(man["promotable"]),
             notes="Provisional CPU router (R166). Non-promotable: dataset rows are not human-reviewed.")
print(json.dumps(reg.verify(), indent=1))
