from structured_extract import _EDUCATION_RE, _education_level


def test_multi_degree_picks_minimum_floor() -> None:
    assert _education_level("Bachelor's, Master's, or PhD in Computer Science") == "Bachelor's Degree"
    assert _education_level("Currently pursuing a BS/MS degree in Electrical Engineering") == "Bachelor's Degree"
    assert _education_level("MS or PhD in Machine Learning required") == "Master's Degree / MBA"
    assert _education_level("PhD in Physics required") == "Doctorate / PhD"


def test_preferred_degree_does_not_inflate_floor() -> None:
    text = "Bachelor's degree required; Master's degree or PhD preferred."
    assert _education_level(text) == "Bachelor's Degree"
    assert _education_level("Master's degree in Computer Science is a plus.") is None


def test_false_positives_rejected() -> None:
    noisy = (
        "Experience with LLM agents, reviewing JD specs, MS Office, Scrum Master workflows, "
        "Security Master systems, Integrated Master Schedules, and ability to master the menu."
    )
    assert _EDUCATION_RE.search(noisy) is None
    assert _education_level(noisy) is None


def test_multilingual_tw_and_ja() -> None:
    assert _education_level("具備資訊工程學士、碩士或博士學位") == "Bachelor's Degree"
    assert _education_level("大學／碩士以上學歷") == "Bachelor's Degree"
    assert _education_level("情報科学の修士（博士前期課程）以上") == "Master's Degree / MBA"
    assert _education_level("物理学の博士号取得者") == "Doctorate / PhD"


def test_high_school_ged_and_associate_floors() -> None:
    assert _education_level("High school diploma or associate degree required; bachelor's degree -preferred") == "High School Diploma / GED"
    assert _education_level("Diploma or General Education Degree (GED) required. Bachelor's preferred.") == "High School Diploma / GED"
    assert _education_level("HS Diploma required; AS or BS Degree in Chemistry") == "High School Diploma / GED"
    assert _education_level("Bachelor's degree in engineering (or HS / GED with equivalent experience).") == "High School Diploma / GED"
    assert _education_level("High school/GED + 4 years experience; Bachelor's + 1 year") == "High School Diploma / GED"
    assert _education_level("Secondary school or university degree in a technical field.") == "High School Diploma / GED"
    assert _education_level("AS or BS Degree in Microbiology") == "Associate Degree"
    assert _education_level("Associate's + 2 years experience; Bachelor's + 1 year") == "Associate Degree"
    # Negative guards
    assert _education_level("Support for Ground Enterprise Directorate (GED). Bachelor's degree in Systems Engineering.") == "Bachelor's Degree"
    assert _education_level("Teaching experience in an elementary, middle, or high school. Bachelor's degree required.") == "Bachelor's Degree"
