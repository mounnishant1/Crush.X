"""Product-facing agent layer (Phase 2 of the AURA-X ULTRA programme)."""
from .products import (
    AGENT_IDS,
    PRODUCT_AGENTS,
    AgentConfigError,
    Boundaries,
    ProductAgent,
    ProductAgentRegistry,
    build_product_registry,
)

__all__ = [
    "AGENT_IDS",
    "PRODUCT_AGENTS",
    "AgentConfigError",
    "Boundaries",
    "ProductAgent",
    "ProductAgentRegistry",
    "build_product_registry",
]
