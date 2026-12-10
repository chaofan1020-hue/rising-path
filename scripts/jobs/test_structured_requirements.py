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
  7. gate v1          prose-only company intros never become requirements
  8. gate v1.1        item layer: company-intro sentences, paragraph labels,
                      comma-led / "and "-led sentence tails and short non-verbal
                      fragments are removed, while terse skill bullets
                      ("Python, SQL, Spark", "Redux + TanStack Query") survive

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
check("facet_python", "python" in [value.lower() for value in shape["facets"].get("skills", [])],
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

# --------------------------------------------------------------------------
# Quality gate v1 - regression tests for the "company intro published as a
# requirement" defect (production row 683544, Meta).

# 7. Pure prose, no bullet, no section header -> not a requirements section.
META_INTRO = (
    "Meta Platforms, Inc. is accepting resumes for multiple Software Engineer "
    "(Systems) positions in Bellevue, WA.\n\n"
    "Meta Platforms, Inc. (Meta), formerly known as Facebook Inc., builds "
    "technologies that help people connect, find communities, and grow "
    "businesses. When Facebook launched in 2004, it changed the way people "
    "connect. Apps and services like Messenger, Instagram, and WhatsApp further "
    "empowered billions around the world. Now, Meta is moving beyond 2D screens "
    "toward immersive experiences like augmented and virtual reality to help "
    "build the next evolution in social technology. To apply, click "
    "\"Apply to Job\" online on this web page."
)
meta = parse_job(description=META_INTRO)
check("gate_meta_no_requirements", "requirements" not in meta["sections"],
      str(meta["sections"]))
check("gate_meta_empty_payload",
      meta["sections"] == {} and meta["facets"] == {}
      and meta["item_count"] == 0 and meta["section_count"] == 0,
      str(meta))
check("gate_meta_dropped",
      meta["quality"]["dropped"] == ["requirements"]
      and "prose-only" in meta["quality"]["reason"],
      str(meta["quality"]))
check("gate_quality_shape",
      {"gate", "dropped", "reason"} <= set(meta["quality"])
      and meta["quality"]["gate"] == "v1.1", str(meta["quality"]))

# 8. A real bullet requirement list is untouched.
real = parse_job(
    description="",
    requirements=(
        "- 5+ years of experience building distributed systems "
        "- Bachelor's degree in Computer Science or a related field "
        "- Proficiency with Kubernetes, Terraform and AWS "
        "- Strong communication skills"),
)
check("gate_real_bullets_kept",
      len(real["sections"].get("requirements", [])) == 4
      and real["quality"]["dropped"] == [],
      str(real["sections"]) + " " + str(real["quality"]))

# 9. plus/bonus items stay in `preferred`; the hard item stays in `requirements`.
bonus = parse_job(
    description="",
    requirements=(
        "- 3+ years of Python experience "
        "- Experience with AWS is a plus "
        "- Familiarity with Kubernetes is a bonus"),
)
check("gate_preferred_kept", len(bonus["sections"].get("preferred", [])) == 2,
      str(bonus["sections"]))
check("gate_preferred_hard_kept",
      any("Python" in it for it in bonus["sections"].get("requirements", [])),
      str(bonus["sections"]))
check("gate_preferred_not_dropped", bonus["quality"]["dropped"] == [],
      str(bonus["quality"]))

# 10. Enpal-style German company/benefit bullets must not become requirements
#     (nor preferred): structure exists, but zero requirement cues.
enpal = parse_job(
    description="",
    requirements=(
        "- Unser Ziel ist eine Solaranlage auf jedem Dach, ein Speicher in "
        "jedem Haus und ein E-Auto in jeder Garage "
        "- Enpal macht das möglich mit einer integrierten Gesamtlösung für "
        "dezentrale Energie - von Solaranlage und Batteriespeicher über "
        "Wallbox bis zur Wärmepumpe "
        "- Herzstück ist unsere KI-gestützte Plattform Enpal.One, die tausende "
        "Systeme intelligent vernetzt"),
)
check("gate_enpal_not_requirements",
      "requirements" not in enpal["sections"] and "preferred" not in enpal["sections"],
      str(enpal["sections"]))
check("gate_enpal_dropped_reason",
      enpal["quality"]["dropped"] == ["requirements"]
      and "cue ratio" in enpal["quality"]["reason"],
      str(enpal["quality"]))

# 11. Duty prose under an explicit requirements header -> cue ratio below 1/3.
duties = parse_job(
    description="",
    requirements=(
        "Requirements - This team is focused on the operational excellence of "
        "our Salary Sacrifice Scheme for employers - This role is designed for "
        "a seasoned B2B service delivery professional who wants high autonomy - "
        "Alongside the day-to-day activities, you will own strategic projects "
        "- Electric Car Leasing"),
)
check("gate_duty_prose_dropped",
      "requirements" not in duties["sections"]
      and duties["quality"]["dropped"] == ["requirements"],
      str(duties["sections"]) + " " + str(duties["quality"]))

# 12. responsibilities keep their prose: duty sentences never carry cue words.
resp = parse_job(
    description=("What you'll do: Build the product roadmap. Ship features "
                 "every week. Talk to customers about their workflows."),
)
check("gate_responsibilities_untouched",
      len(resp["sections"].get("responsibilities", [])) >= 3,
      str(resp["sections"]))

# 13. Lowercase colon headers are still headers ("Required qualifications,
#     skills and capabilities:", "You should:").
jpm = parse_job(
    description=(
        "Required qualifications, skills and capabilities:\n"
        "Experience in a client facing role and/or in an administrative capacity\n"
        "Strong proficiency in Microsoft Office Suite\n"
        "Excellent written and verbal communication skills"),
)
check("gate_colon_header_requirements",
      len(jpm["sections"].get("requirements", [])) >= 3,
      str(jpm["sections"]))

apple = parse_job(
    description="",
    requirements=(
        "You should: Be available to work nights and weekends. "
        "Have experience in retail or sales. Be proficient in spoken English."),
)
check("gate_inline_you_should_header",
      len(apple["sections"].get("requirements", [])) >= 3,
      str(apple["sections"]))

# --------------------------------------------------------------------------
# Gate v1.1 item layer - production leaks found in rows 684314 / 684324 /
# 684308. Each test keeps a real bullet list around the bad item so the check
# also proves the item layer does not collapse the section.

# 14. The company intro sentence published as a bullet (684314, Motorway).
motorway = parse_job(
    description=(
        "About Motorway. Motorway is the UK's largest online car-selling platform. "
        "We connect private sellers directly with over 8,000 dealers nationwide."),
    requirements=(
        "- Motorway is the UK's largest online car-selling platform. "
        "- 3+ years of experience in a sales or customer-facing role "
        "- Strong communication skills and attention to detail "
        "- Comfortable working in a fast-paced environment"),
    company="Motorway",
)
motorway_req = motorway["sections"].get("requirements", [])
check("item_gate_company_intro_dropped",
      not any("largest online" in it for it in motorway_req), str(motorway_req))
check("item_gate_company_intro_keeps_real",
      len(motorway_req) == 3, str(motorway_req))
check("item_gate_company_intro_reason",
      any(d.get("rules", {}).get("company_intro") for d in
          motorway.get("quality", {}).get("item_drops", [])),
      str(motorway.get("quality")))

# 15. A paragraph label stored as an item (684324, Penumbra).
label = parse_job(
    description="",
    requirements=(
        "- General Summary "
        "- 5+ years of sourcing or commodity management experience "
        "- Strong negotiation and supplier management skills"),
)
label_req = label["sections"].get("requirements", [])
check("item_gate_label_dropped",
      not any(it.strip().lower().startswith("general summary") for it in label_req),
      str(label_req))
check("item_gate_label_keeps_real", len(label_req) == 2, str(label_req))

# 16. A sentence tail starting with a comma (684314).
tail = parse_job(
    description="",
    requirements=(
        "- 3+ years of experience in B2B sales "
        "- , take on new challenges, and really make your mark. "
        "- Solid understanding of CRM and pipeline management"),
)
tail_req = tail["sections"].get("requirements", [])
check("item_gate_comma_tail_dropped",
      not any(it.lstrip().startswith(",") for it in tail_req), str(tail_req))
check("item_gate_comma_tail_keeps_real", len(tail_req) == 2, str(tail_req))

# 17. A terse skill bullet must survive the short-fragment rule.
skills = parse_job(
    description="",
    requirements=(
        "- Python, SQL, Spark "
        "- 5+ years of experience building ETL pipelines "
        "- Strong communication skills"),
)
skills_req = skills["sections"].get("requirements", [])
check("item_gate_skill_bullet_kept",
      any("Python" in it and "SQL" in it for it in skills_req), str(skills_req))
check("item_gate_skill_no_false_drop",
      len(skills_req) == 3 and not skills["quality"].get("item_drops"),
      str(skills_req) + " " + str(skills["quality"]))

# 17b. Tool/label bullets that only look short are noun phrases, not tails.
tools = parse_job(
    description="",
    requirements=(
        "- Redux + TanStack Query "
        "- Machine learning "
        "- 4+ years of experience shipping mobile apps "
        "- Experience with CI/CD pipelines"),
)
tools_req = tools["sections"].get("requirements", [])
check("item_gate_tool_bullets_kept",
      any("Redux" in it for it in tools_req) and any("Machine learning" in it for it in tools_req),
      str(tools_req))

# 18. Skills: word boundaries, canonical labels and ambiguous brand names.
# The old substring matcher stored excel/rust/scala for "excellence", "trust"
# and "scalable" (~400k production rows); these cases pin the replacement.
def _skills_of(text):
    return parse_job(description=text)["facets"].get("skills", [])


check("skills_excel_verb_guard",
      "Excel" not in _skills_of(
          "Requirements\n- You will excel at building models\n"
          "- Strong SQL and Python skills\n- Own the planning cycle"),
      str(_skills_of("Requirements\n- You will excel at building models\n"
                     "- Strong SQL and Python skills\n- Own the planning cycle")))
check("skills_workday_metadata_guard",
      "Workday" not in _skills_of(
          "Requirements\n- Workday Global Grade: 19\n- Strong Excel and SQL skills"),
      "workday metadata leaked")
check("skills_workday_prose_guard",
      "Workday" not in _skills_of(
          "Requirements\n- The workday starts early and ends late\n- Strong SQL skills"),
      "workday prose leaked")
check("skills_scala_not_substring",
      "Scala" not in _skills_of(
          "Requirements\n- Build scalable services at scale\n- Strong Python and SQL skills"),
      "scala matched scalable")
check("skills_rust_not_substring",
      "Rust" not in _skills_of(
          "Requirements\n- We trust our engineers to own their work\n- Strong Python skills"),
      "rust matched trust")
spark_skills = _skills_of(
    "Requirements\n- Experience with Python, SQL, Spark and Airflow\n- Build the data pipeline")
check("skills_spark_canonical", "Apache Spark" in spark_skills and "Python" in spark_skills,
      str(spark_skills))
check("skills_healthcare_tokens",
      "CPR" in _skills_of(
          "Requirements\n- Current CPR certification required\n- Support the nursing team"),
      "cpr missing")
check("skills_limit_ten",
      len(_skills_of(
          "Requirements\n- Experience with Python, Java, JavaScript, TypeScript, Go, Rust, "
          "C++, C#, SQL and AWS\n- Docker, Kubernetes and Terraform for deployment")) == 10,
      "skill limit not applied")

if FAILURES:
    print(f"FAILED ({len(FAILURES)})")
    for f in FAILURES:
        print("  -", f)
    sys.exit(1)

print("all structured-requirements tests passed")
