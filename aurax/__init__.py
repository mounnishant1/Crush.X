"""AURA-X: the reasoning, routing, safety and evaluation layer for Crush.X.

This package is the *actual* AURA-X implementation that lives in this
repository.  It is intentionally split into independently testable layers:

    registry/    agent, capability and engine registries + evidence verification
    data/        dataset schema, provenance, de-duplication, splitting, review
    router/      CPU routing models (agent / capability / domain / intent)
    pipeline/    the layered request pipeline, permission layer, memory
    eval/        matched-condition evaluation, statistics, qualification gates
    gpu/         QLoRA training infrastructure + Windows overnight runner
    serving/     versioned model registry, rollback, local HTTP inference
    integrations/Crush.X application bindings (web app + Unity lens engine)
"""

__version__ = "R166.dev0"
SUITE = "aura-x"
