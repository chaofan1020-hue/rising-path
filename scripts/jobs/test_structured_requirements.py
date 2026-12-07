# -*- coding: utf-8 -*-
"""Self-tests for the structured-requirements parser.

These encode the specific defects found while validating against 400 real
production rows, so a future regex tweak cannot silently bring them back:

  1. header residue   "...meet deadlines Desirable / nice to have" must not leak
  2. prose guard      "...in line with manufacturer requirements" must not be
                      treated as a section header
  3. ALL-CAPS headers "WHAT WE CAN OFFER YOU" must start a section
  4. run-on recovery  a lost-bullet blob must be split back into requirements
  5. cross-source dedupe: the same bullet in both the field and the description
                      must appear once
  6. attribution      a bullet under an explicit "Preferred qualifications"
                      header stays preferred even if the requirements field also
                      contains it

Run:  python scripts/jobs/test_structured_requirements.py
"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from structured_requirements import (  # noqa: E402
    _strip_trailing_header,
    parse_job,
)

FAILURES: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        FAILURES.append(f"{name}: {detail}")


# 1 ---------------------------------------------------------------------------
got = _strip_trailing_header(
    "Pragmatic self-starter with the ability to manage multiple tasks and "
    "meet deadlines Desirable / nice to have")
check("header_residue", got == "Pragmatic self-starter with the ability to "
      "manage multiple tasks and meet deadlines", repr(got))

# 2 ---------------------------------------------------------------------------
prose = ("Receiving deliveries, processing orders and managing returns in line "
         "with manufacturer requirements")
check("prose_guard", _strip_trailing_header(prose) == prose,
      repr(_strip_trailing_header(prose)))

# 3 ---------------------------------------------------------------------------
res = parse_job(
    description="",
    requirements=(
        "- Excellent UI development skills in JavaScript/TypeScript "
        "- Strong problem-solving skills and attention to detail "
        "WHAT WE CAN OFFER YOU - Competitive compensation - Annual bonus"),
)
check("allcaps_header", "benefits" in res["sections"],
      str({k: len(v) for k, v in res["sections"].items()}))
check("allcaps_header_no_leak",
      all("WHAT WE CAN OFFER YOU" not in it for v in res["sections"].values() for it in v),
      str(res["sections"].get("requirements")))

# 4 ---------------------------------------------------------------------------
runon = parse_job(
    description="",
    requirements=(
        "10+ years product management and/or Product Design 10+ years of "
        "experience working collaboratively with engineering, design and user "
        "research teams Experience navigating through the full product "
        "life-cycle Experience presenting to executive audiences"),
)
check("runon_split", len(runon["sections"].get("requirements", [])) >= 4,
      str(runon["sections"].get("requirements")))
check("runon_years", runon["facets"].get("experience_min_years") == 10,
      str(runon["facets"]))

# 5 ---------------------------------------------------------------------------
dup = parse_job(
    description="Requirements - Experience with React - Strong SQL skills",
    requirements="Experience with React - Strong SQL skills",
    responsibilities="",
)
req = dup["sections"].get("requirements", [])
check("cross_source_dedupe", len(req) == len(set(req)), str(req))

# 6 ---------------------------------------------------------------------------
attr = parse_job(
    description="",
    requirements=(
        "Experience with React - Experience with TypeScript - "
        "Preferred qualifications - Experience with GraphQL - "
        "Experience with design systems"),
)
pref = attr["sections"].get("preferred", [])
check("attribution_preferred", any("GraphQL" in it for it in pref),
      str({k: v for k, v in attr["sections"].items()}))

# --------------------------------------------------------------------------
# shape contract
shape = parse_job(
    description="About the role - Build things - Ship things "
                "Requirements - 5+ years of Python - Bachelor's degree in "
                "Computer Science",
)
check("shape_keys", {"sections", "facets", "item_count", "section_count"} <= set(shape),
      str(list(shape)))
check("shape_item_count_consistent",
      shape["item_count"] == sum(len(v) for v in shape["sections"].values()),
      f"{shape['item_count']} vs {shape['sections']}")
check("facet_python", "python" in shape["facets"].get("skills", []),
      str(shape["facets"]))
check("facet_degree", shape["facets"].get("education_level") == "bachelor",
      str(shape["facets"]))

# --------------------------------------------------------------------------
# optional bullets self-labelled inside the requirements blob are re-labelled
optional = parse_job(
    description="",
    requirements=(
        "- 5+ years of Python experience "
        "- Experience with fintech or payments (nice to have) "
        "- Kubernetes and Terraform is a plus "
        "- Lead cross-team design reviews"),
)
opt_pref = optional["sections"].get("preferred", [])
opt_req = optional["sections"].get("requirements", [])
check("optional_promoted_paren", any("fintech" in it for it in opt_pref), str(optional["sections"]))
check("optional_promoted_plus", any("Kubernetes" in it for it in opt_pref), str(optional["sections"]))
check("optional_hard_stays", any("Python" in it for it in opt_req), str(optional["sections"]))
check("optional_no_leak", all("fintech" not in it for it in opt_req), str(optional["sections"]))

# ...but a hard requirement that merely mentions a preferred location must not move
hard = parse_job(
    description="",
    requirements=("- 4 years of backend engineering required "
                  "- Role is based in Austin, TX"),
)
check("hard_not_promoted", "preferred" not in hard["sections"], str(hard["sections"]))
check("hard_kept", len(hard["sections"].get("requirements", [])) == 2, str(hard["sections"]))

if FAILURES:
    print(f"FAILED ({len(FAILURES)})")
    for f in FAILURES:
        print("  -", f)
    sys.exit(1)

print("all structured-requirements tests passed")
