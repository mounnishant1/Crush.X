"""Specialist reasoning engine.

Every function here is a bounded, deterministic tool.  Where a tool is a genuine
implementation (arithmetic, algebra, constraint solving, scheduling, allocation,
transliteration) it says so.  Where the production system must call a fine-tuned
model instead (free-form translation, open-ended ideation, avatar speech, video
editing) the tool is marked and behaves conservatively: it either uses an
explicit, auditable table or refuses.  Nothing here pretends to be an LLM.
"""
from __future__ import annotations

import ast
import itertools
import math
import operator
import re
from dataclasses import dataclass, field
from typing import Any, Iterable, Sequence

from ..registry.store import Registry
from .intent import LENS_CATALOG

MAX_CONSTRAINT_COMBINATIONS = 200_000


class CapabilityUnavailable(RuntimeError):
    """Raised when a capability genuinely is not implemented."""


@dataclass
class ToolResult:
    ok: bool
    value: Any = None
    method: str = "deterministic"
    detail: str = ""
    confidence: float = 1.0
    trace: dict[str, Any] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok, "value": self.value, "method": self.method,
            "detail": self.detail, "confidence": self.confidence, "trace": self.trace,
        }


# ---------------------------------------------------------------------------
# arithmetic / algebra
# ---------------------------------------------------------------------------
_BIN_OPS = {
    ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
    ast.Div: operator.truediv, ast.FloorDiv: operator.floordiv, ast.Mod: operator.mod,
    ast.Pow: operator.pow,
}
_UNARY_OPS = {ast.UAdd: operator.pos, ast.USub: operator.neg}


def _eval_node(node: ast.AST) -> float:
    if isinstance(node, ast.Expression):
        return _eval_node(node.body)
    if isinstance(node, ast.Constant):
        if isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
            return float(node.value)
        raise ValueError(f"unsupported constant {node.value!r}")
    if isinstance(node, ast.BinOp):
        op = _BIN_OPS.get(type(node.op))
        if op is None:
            raise ValueError(f"unsupported operator {type(node.op).__name__}")
        left, right = _eval_node(node.left), _eval_node(node.right)
        if isinstance(node.op, ast.Pow) and abs(right) > 12:
            raise ValueError("exponent too large")
        return op(left, right)
    if isinstance(node, ast.UnaryOp):
        op = _UNARY_OPS.get(type(node.op))
        if op is None:
            raise ValueError("unsupported unary operator")
        return op(_eval_node(node.operand))
    raise ValueError(f"unsupported expression node {type(node).__name__}")


_MATH_FILLER = re.compile(
    r"^\s*(?:what(?:'s| is)|calculate|compute|how much is|how many is|evaluate|solve|"
    r"tell me|please|the sum of|=)\s*",
)


def normalize_math(text: str) -> str:
    """Rewrite common natural-language arithmetic into an expression."""
    t = (text or "").lower().strip()
    t = t.rstrip("?.! ")
    for _ in range(4):  # strip stacked filler ("what is the sum of 2 plus 2")
        t = _MATH_FILLER.sub("", t).strip()
    t = t.replace("×", "*").replace("÷", "/").replace("−", "-").replace(",", "")
    t = re.sub(r"\bplus\b", "+", t)
    t = re.sub(r"\bminus\b", "-", t)
    t = re.sub(r"\b(times|multiplied by)\b", "*", t)
    t = re.sub(r"\b(divided by|over)\b", "/", t)
    t = re.sub(r"\bto the power of\b", "**", t)
    t = re.sub(r"\b(squared)\b", "**2", t)
    t = re.sub(r"\bsquare root of\b", "sqrt", t)
    # "20% of 150" -> "0.20*150"
    t = re.sub(r"(\d+(?:\.\d+)?)\s*%\s*of\s*", r"(\1/100)*", t)
    t = re.sub(r"(\d+(?:\.\d+)?)\s*%", r"(\1/100)", t)
    return t.strip()


def arithmetic(expression: str) -> ToolResult:
    """Evaluate a pure arithmetic expression. No names, no calls, depth limited."""
    normalized = normalize_math(expression)
    # Resolve square roots on literal operands before parsing, so the AST that
    # reaches the evaluator contains numbers only.
    def _sqrt(match: re.Match) -> str:
        return repr(round(math.sqrt(float(match.group(1))), 10))
    normalized = re.sub(r"sqrt\s*\(?\s*(\d+(?:\.\d+)?)\s*\)?", _sqrt, normalized)
    if "sqrt" in normalized:
        return ToolResult(False, None, "arithmetic", "sqrt requires a numeric literal operand")
    try:
        tree = ast.parse(normalized, mode="eval")
        value = _eval_node(tree)
    except (SyntaxError, ValueError, ZeroDivisionError, OverflowError) as exc:
        return ToolResult(False, None, "arithmetic", f"cannot evaluate: {exc}")
    if abs(value) > 1e15:
        return ToolResult(False, None, "arithmetic", "result out of supported range")
    rounded = round(value, 10)
    if rounded == int(rounded):
        rounded = int(rounded)
    return ToolResult(True, rounded, "arithmetic", trace={"normalized": normalized})


def algebra(equation: str, variable: str = "x") -> ToolResult:
    """Solve a single-variable linear equation of the form ``a*x + b = c``."""
    raw = normalize_math(equation)
    raw = re.sub(r"^\s*(?:solve|find|calculate|what is|what's)?\s*", "", raw)
    raw = re.sub(r"^[a-z]\s+if\s+", "", raw)           # "x if 2x - 5 = 11"
    raw = re.sub(r"^x\s*if\s*", "", raw)
    raw = raw.replace("if", "") if raw.count("=") == 1 and " if " in raw else raw
    raw = re.sub(r"\b(?:equals|equal to|is equal to|is)\b", "=", raw)
    raw = raw.replace("x =", "x=").replace(" ", "")
    raw = raw.rstrip("?.! ")
    if "=" not in raw:
        return ToolResult(False, None, "algebra", "no '=' in equation")
    left, right = raw.split("=", 1)
    try:
        lhs = _collect_linear(left, variable)
        rhs = _collect_linear(right, variable)
    except ValueError as exc:
        return ToolResult(False, None, "algebra", str(exc))
    a = lhs[0] - rhs[0]
    b = lhs[1] - rhs[1]
    if abs(a) < 1e-12:
        if abs(b) < 1e-12:
            return ToolResult(True, "infinite solutions", "algebra")
        return ToolResult(True, "no solution", "algebra")
    solution = round(-b / a, 10)
    if solution == int(solution):
        solution = int(solution)
    return ToolResult(True, {variable: solution}, "algebra", trace={"a": a, "b": b})


def _collect_linear(expr: str, variable: str) -> tuple[float, float]:
    """Return (coefficient, constant) for a linear expression in ``variable``."""
    expr = expr.replace(f"{variable}{variable}", f"{variable}^2")
    if "^2" in expr or f"{variable}*{variable}" in expr:
        raise ValueError("only linear equations are supported")
    terms = re.findall(r"[+-]?[^+-]+", expr)
    coeff = 0.0
    const = 0.0
    for term in terms:
        if not term:
            continue
        if variable in term:
            number = term.replace(variable, "").replace("*", "")
            if number in ("", "+"):
                coeff += 1.0
            elif number == "-":
                coeff -= 1.0
            else:
                coeff += float(number)
        else:
            const += float(term)
    return coeff, const


# ---------------------------------------------------------------------------
# logic
# ---------------------------------------------------------------------------
def deduce(premises: Sequence[str], conclusion: str) -> ToolResult:
    """Propositional deduction: modus ponens and modus tollens chains.

    Premises are sentences of the form ``if A then B``, ``A``, ``not A``.
    The function returns whether the conclusion follows, is contradicted, or is
    undetermined.  It never guesses.
    """
    facts: set[str] = set()
    negations: set[str] = set()
    implications: list[tuple[str, str]] = []

    def atom(text: str) -> tuple[str, bool]:
        t = re.sub(r"\s+", " ", text.strip().lower().rstrip("."))
        negated = False
        while t.startswith("not "):
            negated = not negated
            t = t[3:].strip()
        if t.startswith("it is not the case that "):
            negated = not negated
            t = t[len("it is not the case that "):].strip()
        return t, negated

    for premise in list(premises) + [conclusion]:
        p = re.sub(r"\s+", " ", premise.strip().lower().rstrip("."))
        m = re.match(r"if (.+?) then (.+)$", p)
        if m:
            a, neg_a = atom(m.group(1))
            b, neg_b = atom(m.group(2))
            implications.append(((a if not neg_a else f"not {a}"), (b if not neg_b else f"not {b}")))
            continue
        a, neg_a = atom(premise)
        (negations if neg_a else facts).add(a)

    derived = True
    steps = 0
    while derived and steps < 100:
        derived = False
        steps += 1
        for antecedent, consequent in implications:
            if antecedent in facts and consequent not in facts:
                facts.add(consequent)
                derived = True
            if _negate(consequent) in facts and antecedent not in negations:
                negations.add(antecedent)
                derived = True

    target, target_neg = atom(conclusion)
    target_key = target
    if target_neg:
        if target_key in facts:
            return ToolResult(True, "contradicted", "deduction",
                              "conclusion is the negation of a derived fact")
        if target_key in negations:
            return ToolResult(True, "follows", "deduction", trace={"steps": steps})
        return ToolResult(True, "undetermined", "deduction", "cannot derive the negation")
    if target_key in facts:
        return ToolResult(True, "follows", "deduction", trace={"steps": steps})
    if target_key in negations:
        return ToolResult(True, "contradicted", "deduction",
                          "conclusion contradicts a derived fact")
    return ToolResult(True, "undetermined", "deduction", "no derivation found")


def _negate(atom_text: str) -> str:
    return atom_text[4:] if atom_text.startswith("not ") else f"not {atom_text}"


# ---------------------------------------------------------------------------
# constraints / scheduling / allocation
# ---------------------------------------------------------------------------
def solve_constraints(
    variables: dict[str, tuple[int, int]],
    constraints: Sequence[str],
) -> ToolResult:
    """Solve a small integer constraint system by bounded enumeration.

    ``variables`` maps name -> (low, high) inclusive.  Constraints use the
    variables, integer literals and the operators ``<= >= == != < >`` plus
    ``+ - *``.  Returns all solutions, or reports unsatisfiability / bounds.
    """
    names = list(variables)
    combination_count = 1
    for name in names:
        low, high = variables[name]
        combination_count *= max(0, high - low + 1)
    if combination_count == 0:
        return ToolResult(True, [], "constraint_search", "empty domain")
    if combination_count > MAX_CONSTRAINT_COMBINATIONS:
        return ToolResult(False, None, "constraint_search",
                          f"{combination_count} combinations exceeds limit "
                          f"{MAX_CONSTRAINT_COMBINATIONS}")

    compiled = []
    for constraint in constraints:
        compiled.append(_compile_constraint(constraint, names))

    solutions = []
    for combo in itertools.product(*(range(variables[n][0], variables[n][1] + 1) for n in names)):
        assignment = dict(zip(names, combo))
        if all(check(assignment) for check in compiled):
            solutions.append(assignment)
    return ToolResult(True, solutions, "constraint_search",
                      trace={"searched": combination_count, "found": len(solutions)})


_ALLOWED_CMP = {
    ast.Lt: operator.lt, ast.LtE: operator.le, ast.Gt: operator.gt,
    ast.GtE: operator.ge, ast.Eq: operator.eq, ast.NotEq: operator.ne,
}


def _compile_constraint(constraint: str, names: Sequence[str]):
    text = constraint.replace("≤", "<=").replace("≥", ">=").replace("≠", "!=")
    tree = ast.parse(text, mode="eval")

    def eval_node(node: ast.AST, env: dict[str, int]) -> Any:
        if isinstance(node, ast.Expression):
            return eval_node(node.body, env)
        if isinstance(node, ast.Constant):
            if not isinstance(node.value, (int, float)):
                raise ValueError("non-numeric literal in constraint")
            return node.value
        if isinstance(node, ast.Name):
            if node.id not in env:
                raise ValueError(f"unknown variable {node.id!r}")
            return env[node.id]
        if isinstance(node, ast.BinOp):
            op = _BIN_OPS.get(type(node.op))
            if op is None:
                raise ValueError("unsupported operator in constraint")
            return op(eval_node(node.left, env), eval_node(node.right, env))
        if isinstance(node, ast.UnaryOp):
            op = _UNARY_OPS.get(type(node.op))
            if op is None:
                raise ValueError("unsupported unary operator in constraint")
            return op(eval_node(node.operand, env))
        if isinstance(node, ast.Compare):
            left = eval_node(node.left, env)
            for op_node, comparator in zip(node.ops, node.comparators):
                right = eval_node(comparator, env)
                fn = _ALLOWED_CMP.get(type(op_node))
                if fn is None:
                    raise ValueError("unsupported comparison")
                if not fn(left, right):
                    return False
                left = right
            return True
        raise ValueError(f"unsupported constraint node {type(node).__name__}")

    def check(env: dict[str, int]) -> bool:
        return bool(eval_node(tree, env))

    return check


def schedule(tasks: Sequence[dict[str, Any]]) -> ToolResult:
    """Schedule dependency-ordered tasks into the earliest feasible slot.

    Each task: ``{"id": str, "duration": int, "depends_on": [ids], "earliest": int}``.
    Returns start times plus the critical path length.  Detects cycles.
    """
    by_id = {t["id"]: t for t in tasks}
    if len(by_id) != len(tasks):
        return ToolResult(False, None, "scheduling", "duplicate task ids")
    for task in tasks:
        for dep in task.get("depends_on", []):
            if dep not in by_id:
                return ToolResult(False, None, "scheduling", f"unknown dependency {dep!r}")

    start: dict[str, int] = {}
    visiting: set[str] = set()

    def finish_time(task_id: str) -> int:
        if task_id in start:
            return start[task_id] + int(by_id[task_id]["duration"])
        if task_id in visiting:
            raise ValueError(f"dependency cycle at {task_id!r}")
        visiting.add(task_id)
        task = by_id[task_id]
        base = int(task.get("earliest", 0))
        ready = max([base] + [finish_time(d) for d in task.get("depends_on", [])])
        start[task_id] = ready
        visiting.discard(task_id)
        return ready + int(task["duration"])

    try:
        for task in tasks:
            finish_time(task["id"])
    except ValueError as exc:
        return ToolResult(False, None, "scheduling", str(exc))

    makespan = max((start[t] + int(by_id[t]["duration"]) for t in by_id), default=0)
    ordered = sorted(start, key=lambda t: (start[t], t))
    return ToolResult(True, {
        "start": {t: start[t] for t in ordered},
        "order": ordered,
        "makespan": makespan,
    }, "scheduling")


def allocate(budget: float, claims: Sequence[dict[str, Any]]) -> ToolResult:
    """Integer allocation of a bounded budget by largest-remainder, honouring minimums."""
    if budget < 0:
        return ToolResult(False, None, "allocation", "negative budget")
    minimums = [float(c.get("minimum", 0)) for c in claims]
    if sum(minimums) > budget + 1e-9:
        return ToolResult(False, None, "allocation", "minimums exceed budget")
    weights = [max(0.0, float(c.get("weight", 1.0))) for c in claims]
    total_weight = sum(weights)
    if total_weight <= 0:
        return ToolResult(False, None, "allocation", "all weights are zero")

    remaining = budget - sum(minimums)
    exact = [remaining * w / total_weight for w in weights]
    floors = [math.floor(e) for e in exact]
    leftover = budget - sum(minimums) - sum(floors)
    order = sorted(range(len(claims)), key=lambda i: (-(exact[i] - floors[i]), i))
    for i in order[: int(round(leftover))]:
        floors[i] += 1
    result = [
        {"id": claims[i].get("id", f"claim_{i}"), "amount": minimums[i] + floors[i]}
        for i in range(len(claims))
    ]
    return ToolResult(True, {
        "allocations": result,
        "total": sum(r["amount"] for r in result),
        "budget": budget,
    }, "allocation")


# ---------------------------------------------------------------------------
# code / research
# ---------------------------------------------------------------------------
def explain_code(source: str) -> ToolResult:
    """Statically summarise Python code. Never import or execute it."""
    try:
        tree = ast.parse(source)
    except SyntaxError as exc:
        return ToolResult(False, None, "static_analysis", f"syntax error: {exc.msg} line {exc.lineno}")
    functions = [n.name for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]
    classes = [n.name for n in ast.walk(tree) if isinstance(n, ast.ClassDef)]
    imports = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imports.extend(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            imports.append(node.module or "")
    risky = sorted({
        n.func.id for n in ast.walk(tree)
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
        and n.func.id in {"eval", "exec", "compile", "__import__", "open"}
    })
    return ToolResult(True, {
        "functions": functions,
        "classes": classes,
        "imports": sorted(set(i for i in imports if i)),
        "lines": len(source.splitlines()),
        "risky_calls": risky,
    }, "static_analysis")


def gather(query: str, sources: Sequence[dict[str, Any]], k: int = 3) -> ToolResult:
    """Retrieve supporting passages and keep their provenance attached."""
    q_terms = set(re.findall(r"[a-z0-9]+", query.lower()))
    scored = []
    for source in sources:
        text = source.get("text", "")
        terms = set(re.findall(r"[a-z0-9]+", text.lower()))
        overlap = len(q_terms & terms) / (len(q_terms) or 1)
        if overlap > 0:
            scored.append((overlap, source))
    scored.sort(key=lambda kv: (-kv[0], str(kv[1].get("id", ""))))
    return ToolResult(True, [
        {"id": s.get("id"), "text": s.get("text"), "score": round(sc, 3),
         "source": s.get("source", "unknown")}
        for sc, s in scored[:k]
    ], "lexical_retrieval")


def verify_claim(claim: str, evidence: Sequence[dict[str, Any]]) -> ToolResult:
    """Classify a claim against evidence as supported / refuted / unsupported."""
    claim_terms = set(re.findall(r"[a-z0-9]+", claim.lower())) - {"the", "a", "is", "are", "of", "and"}
    if not claim_terms:
        return ToolResult(True, "unsupported", "claim_check", "empty claim")
    negated_claim = bool(re.search(r"\b(not|no|never|none)\b", claim.lower()))
    best = None
    for item in evidence:
        text = item.get("text", "")
        terms = set(re.findall(r"[a-z0-9]+", text.lower()))
        overlap = len(claim_terms & terms) / len(claim_terms)
        if best is None or overlap > best[0]:
            best = (overlap, item)
    if best is None or best[0] < 0.5:
        return ToolResult(True, "unsupported", "claim_check",
                          "no supplied evidence covers this claim",
                          confidence=round(best[0] if best else 0.0, 3),
                          trace={"evidence_id": best[1].get("id") if best else None})
    overlap, item = best
    text_low = item.get("text", "").lower()
    evidence_negated = bool(re.search(r"\b(not|no|never|none)\b", text_low))
    verdict = "supported" if negated_claim == evidence_negated else "refuted"
    return ToolResult(True, verdict, "claim_check",
                      confidence=round(overlap, 3),
                      trace={"evidence_id": item.get("id")})


def summarize(text: str, k: int = 3) -> ToolResult:
    """Extractive summarisation that keeps sentence provenance."""
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text.strip()) if s.strip()]
    if not sentences:
        return ToolResult(False, None, "extractive_summary", "no sentences")
    if len(sentences) <= k:
        return ToolResult(True, {
            "summary": " ".join(sentences),
            "sentences": list(range(len(sentences))),
        }, "extractive_summary")
    freq: dict[str, int] = {}
    for sentence in sentences:
        for term in set(re.findall(r"[a-z0-9]+", sentence.lower())):
            freq[term] = freq.get(term, 0) + 1
    scored = []
    for index, sentence in enumerate(sentences):
        terms = set(re.findall(r"[a-z0-9]+", sentence.lower()))
        score = sum(freq.get(t, 0) for t in terms) / (len(terms) or 1)
        scored.append((score, index, sentence))
    top = sorted(scored, key=lambda x: (-x[0], x[1]))[:k]
    chosen = sorted(top, key=lambda x: x[1])
    return ToolResult(True, {
        "summary": " ".join(s for _, _, s in chosen),
        "sentences": [i for _, i, _ in chosen],
    }, "extractive_summary")


# ---------------------------------------------------------------------------
# language
# ---------------------------------------------------------------------------
_DEVA_TO_LATIN = {
    "अ": "a", "आ": "aa", "इ": "i", "ई": "ii", "उ": "u", "ऊ": "uu", "ऋ": "ri",
    "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au",
    "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "n",
    "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "n",
    "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n",
    "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
    "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m",
    "य": "y", "र": "r", "ल": "l", "व": "v", "श": "sh", "ष": "sh", "स": "s", "ह": "h",
    "ळ": "l", "क़": "q", "ख़": "kh", "ग़": "g", "ज़": "z", "ड़": "r", "ढ़": "rh", "फ़": "f",
    "ा": "aa", "ि": "i", "ी": "ii", "ु": "u", "ू": "uu", "ृ": "ri", "े": "e",
    "ै": "ai", "ो": "o", "ौ": "au", "ं": "n", "ँ": "n", "ः": "h", "्": "",
    "।": ".", "०": "0", "१": "1", "२": "2", "३": "3", "४": "4",
    "५": "5", "६": "6", "७": "7", "८": "8", "९": "9",
}

_GURMUKHI_TO_LATIN = {
    "ਅ": "a", "ਆ": "aa", "ਇ": "i", "ਈ": "ii", "ਉ": "u", "ਊ": "uu",
    "ਏ": "e", "ਐ": "ai", "ਓ": "o", "ਔ": "au",
    "ਕ": "k", "ਖ": "kh", "ਗ": "g", "ਘ": "gh", "ਙ": "n",
    "ਚ": "ch", "ਛ": "chh", "ਜ": "j", "ਝ": "jh", "ਞ": "n",
    "ਟ": "t", "ਠ": "th", "ਡ": "d", "ਢ": "dh", "ਣ": "n",
    "ਤ": "t", "ਥ": "th", "ਦ": "d", "ਧ": "dh", "ਨ": "n",
    "ਪ": "p", "ਫ": "ph", "ਬ": "b", "ਭ": "bh", "ਮ": "m",
    "ਯ": "y", "ਰ": "r", "ਲ": "l", "ਵ": "v", "ਸ": "s", "ਹ": "h",
    "ਾ": "aa", "ਿ": "i", "ੀ": "ii", "ੁ": "u", "ੂ": "uu", "ੇ": "e",
    "ੈ": "ai", "ੋ": "o", "ੌ": "au", "ਂ": "n", "ੰ": "n", "ਃ": "h", "੍": "",
    "੦": "0", "੧": "1", "੨": "2", "੩": "3", "੪": "4",
    "੫": "5", "੬": "6", "੭": "7", "੮": "8", "੯": "9",
}


def transliterate(text: str, target: str = "latin") -> ToolResult:
    """Script conversion. Native scripts -> Latin is complete; Latin -> native is
    limited to a curated lexicon and refuses to invent spellings."""
    text = text or ""
    if target in ("latin", "roman", "en"):
        table = None
        if any("\u0900" <= ch <= "\u097F" for ch in text):
            table = _DEVA_TO_LATIN
        elif any("\u0A00" <= ch <= "\u0A7F" for ch in text):
            table = _GURMUKHI_TO_LATIN
        if table is None:
            return ToolResult(True, {"text": text, "changed": False}, "transliteration",
                              "input is already Latin script")
        return ToolResult(True, {
            "text": "".join(table.get(ch, ch) for ch in text),
            "changed": True,
        }, "transliteration")

    lexicon = _LATIN_TO_DEVA_LEXICON if target.startswith(("hi", "deva")) else None
    if lexicon is None:
        return ToolResult(False, None, "transliteration",
                          f"latin->{target} needs the specialist model; only hi is supported")
    words = re.split(r"(\s+)", text.lower())
    converted, unknown = [], []
    for word in words:
        if not word.strip():
            converted.append(word)
        elif word in lexicon:
            converted.append(lexicon[word])
        else:
            unknown.append(word)
            converted.append(word)
    return ToolResult(not unknown, {
        "text": "".join(converted),
        "changed": bool(converted),
        "unknown_words": unknown,
    }, "lexicon_transliteration",
        "" if not unknown else f"{len(unknown)} words not in the curated lexicon")


_LATIN_TO_DEVA_LEXICON = {
    "namaste": "नमस्ते", "dhanyavad": "धन्यवाद", "shukriya": "शुक्रिया",
    "kaise": "कैसे", "kya": "क्या", "hai": "है", "mujhe": "मुझे", "mera": "मेरा",
    "meri": "मेरी", "chahiye": "चाहिए", "nahi": "नहीं", "haan": "हाँ",
    "lens": "लेंस", "photo": "फोटो", "camera": "कैमरा", "video": "वीडियो",
    "post": "पोस्ट", "message": "संदेश", "bhai": "भाई", "yaar": "यार",
    "batao": "बताओ", "dikhao": "दिखाओ", "samjhao": "समझाओ", "karo": "करो",
    "thoda": "थोड़ा", "acha": "अच्छा", "abhi": "अभी", "kal": "कल", "aaj": "आज",
}

_PHRASEBOOK: dict[tuple[str, str], dict[str, str]] = {
    ("en", "hi"): {
        "hello": "नमस्ते", "thank you": "धन्यवाद", "good morning": "सुप्रभात",
        "how are you": "आप कैसे हैं", "please": "कृपया", "yes": "हाँ", "no": "नहीं",
        "open the lens": "लेंस खोलो", "send the message": "संदेश भेजो",
    },
    ("en", "es"): {
        "hello": "hola", "thank you": "gracias", "good morning": "buenos días",
        "how are you": "cómo estás", "please": "por favor", "yes": "sí", "no": "no",
    },
    ("en", "fr"): {
        "hello": "bonjour", "thank you": "merci", "good morning": "bonjour",
        "how are you": "comment allez-vous", "please": "s'il vous plaît",
        "yes": "oui", "no": "non",
    },
    ("en", "ar"): {
        "hello": "مرحبا", "thank you": "شكرا", "good morning": "صباح الخير",
        "how are you": "كيف حالك", "please": "من فضلك", "yes": "نعم", "no": "لا",
    },
}


def translate(text: str, source: str = "en", target: str = "hi") -> ToolResult:
    """Phrasebook translation used to exercise the capability contract.

    This is NOT a production translator.  It refuses anything outside the
    audited phrasebook so that a downstream system can distinguish
    "translated" from "passed through unchanged".
    """
    table = _PHRASEBOOK.get((source, target))
    if table is None:
        return ToolResult(False, None, "phrasebook_translation",
                          f"no audited phrasebook for {source}->{target}")
    key = re.sub(r"\s+", " ", (text or "").strip().lower().rstrip("!?."))
    if key in table:
        return ToolResult(True, {"text": table[key], "coverage": "phrase"}, "phrasebook_translation",
                          confidence=1.0)
    words = key.split()
    out = [table[w] for w in words if w in table]
    if len(out) != len(words):
        return ToolResult(False, None, "phrasebook_translation",
                          "input is outside the audited phrasebook; refusing to invent a translation")
    return ToolResult(True, {"text": " ".join(out), "coverage": "word"}, "phrasebook_translation",
                      confidence=0.6)


# ---------------------------------------------------------------------------
# creative / recommendation
# ---------------------------------------------------------------------------
_IDEA_FRAMES = (
    "{topic} in a {style} mood",
    "a {style} take on {topic}",
    "{topic}, but make it {style}",
    "behind the scenes of {topic}",
    "{topic} for people who love {style}",
)
_STYLES = ("golden hour", "neon night", "minimal", "retro film", "candid", "dreamy", "high contrast")


def ideate(topic: str, n: int = 3) -> ToolResult:
    """Deterministic combinatorial ideation. Options are labelled as templates."""
    topic = (topic or "").strip()
    if not topic:
        return ToolResult(False, None, "template_ideation", "empty topic")
    ideas = []
    for index, frame in enumerate(_IDEA_FRAMES):
        if len(ideas) >= n:
            break
        ideas.append(frame.format(topic=topic, style=_STYLES[index % len(_STYLES)]))
    return ToolResult(True, {"ideas": ideas, "method_note": "template composition"}, "template_ideation",
                      confidence=0.5)


def story(topic: str) -> ToolResult:
    topic = (topic or "").strip() or "your day"
    beats = [
        {"beat": "setup", "text": f"Open on {topic}, wide shot, quiet sound."},
        {"beat": "turn", "text": f"Cut close: something changes in {topic}."},
        {"beat": "payoff", "text": f"Return wide; {topic} resolves, caption lands the joke."},
    ]
    return ToolResult(True, {"beats": beats, "method_note": "three-beat template"}, "story_template",
                      confidence=0.5)


def recommend(registry: Registry, favorite_lenses: Sequence[str], usage: dict[str, int] | None = None,
              query: str = "") -> ToolResult:
    """Rank the real lens catalog by favourites, usage and a light query match."""
    usage = usage or {}
    query_low = (query or "").lower()
    scored = []
    for lens in LENS_CATALOG:
        score = 3.0 * (1 if lens in favorite_lenses else 0) + 0.2 * usage.get(lens, 0)
        if lens.replace("-", " ") in query_low or lens.split("-")[0] in query_low:
            score += 1.0
        scored.append({"lens": lens, "score": round(score, 3),
                       "reason": _lens_reason(lens, favorite_lenses, usage.get(lens, 0))})
    scored.sort(key=lambda item: (-item["score"], item["lens"]))
    return ToolResult(True, scored, "personalization_ranking")


def _lens_reason(lens: str, favorites: Sequence[str], uses: int) -> str:
    reasons = []
    if lens in favorites:
        reasons.append("you marked it a favourite")
    if uses:
        reasons.append(f"used {uses}x")
    return ", ".join(reasons) or "unused so far"


def avatar_speak(*_: Any, **__: Any) -> ToolResult:
    """No avatar runtime exists in this repository."""
    raise CapabilityUnavailable("avatar.speak: no avatar runtime is implemented in Crush.X")


def edit_video(*_: Any, **__: Any) -> ToolResult:
    """No video-editing API exists in this repository."""
    raise CapabilityUnavailable("video.edit_clip: no video editing API exists in Crush.X")


# ---------------------------------------------------------------------------
# facade
# ---------------------------------------------------------------------------
class ReasoningEngine:
    """Thin facade so the registry has one engine object to talk to."""

    def __init__(self, registry: Registry | None = None) -> None:
        self.registry = registry

    arithmetic = staticmethod(arithmetic)
    algebra = staticmethod(algebra)
    deduce = staticmethod(deduce)
    solve_constraints = staticmethod(solve_constraints)
    schedule = staticmethod(schedule)
    allocate = staticmethod(allocate)
    explain_code = staticmethod(explain_code)
    gather = staticmethod(gather)
    verify_claim = staticmethod(verify_claim)
    summarize = staticmethod(summarize)
    translate = staticmethod(translate)
    transliterate = staticmethod(transliterate)
    ideate = staticmethod(ideate)
    story = staticmethod(story)
    avatar_speak = staticmethod(avatar_speak)
    edit_video = staticmethod(edit_video)

    def recommend(self, favorite_lenses: Sequence[str], usage: dict[str, int] | None = None,
                  query: str = "") -> ToolResult:
        if self.registry is None:
            raise RuntimeError("ReasoningEngine.recommend needs a registry")
        return recommend(self.registry, favorite_lenses, usage, query)
