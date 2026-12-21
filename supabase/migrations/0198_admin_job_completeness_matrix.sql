-- Q2-3: Single-pass Source x 9 Core Fields completeness matrix RPC for `/admin/quality`.
-- Computes real-time coverage across 100% of active direct-employer jobs in `public.jobs_v3`
-- grouped by ATS vendor / source lane, plus job-weighted company Logo & Description coverage.

CREATE OR REPLACE FUNCTION public.admin_job_completeness_matrix()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '120s'
AS $$
DECLARE
  v_sources jsonb;
  v_company jsonb;
BEGIN
  WITH base AS (
    SELECT
      CASE
        WHEN source_key IS NOT NULL AND position(':' in source_key) > 1
          THEN lower(split_part(source_key, ':', 1))
        ELSE COALESCE(NULLIF(lower(trim(source_system)), ''), 'legacy')
      END AS source_vendor,
      -- octet_length() reads the TOAST header length in O(1) without decompressing 10 GB of JD text.
      (description IS NOT NULL AND octet_length(description) >= 100) AS has_desc,
      (requirements_structured IS NOT NULL AND COALESCE((requirements_structured->>'item_count')::int, 0) > 0) AS has_structured,
      (requirements_structured IS NOT NULL AND jsonb_array_length(COALESCE(requirements_structured->'facets'->'skills', '[]'::jsonb)) > 0) AS has_skills,
      (salary_range IS NOT NULL AND trim(salary_range) <> '') AS has_salary,
      (experience_min_years IS NOT NULL OR experience_max_years IS NOT NULL) AS has_experience,
      (workplace_type IS NOT NULL AND trim(workplace_type) <> '') AS has_workplace,
      (
        (employment_type IS NOT NULL AND trim(employment_type) <> '')
        OR (employment_category IS NOT NULL AND employment_category NOT IN ('', '未知'))
      ) AS has_employment,
      (sponsorship IN ('yes', 'no')) AS has_sponsorship,
      (job_function IS NOT NULL AND job_function NOT IN ('', 'unknown')) AS has_job_function
    FROM public.jobs_v3
    WHERE is_active = true AND is_closed = false
  ),
  agg AS (
    SELECT
      COALESCE(source_vendor, 'TOTAL') AS source,
      (GROUPING(source_vendor) = 1) AS is_total,
      count(*)::int AS total,
      count(*) FILTER (WHERE has_desc)::int AS description,
      count(*) FILTER (WHERE has_structured)::int AS structured,
      count(*) FILTER (WHERE has_skills)::int AS skills,
      count(*) FILTER (WHERE has_salary)::int AS salary,
      count(*) FILTER (WHERE has_experience)::int AS experience,
      count(*) FILTER (WHERE has_workplace)::int AS workplace,
      count(*) FILTER (WHERE has_employment)::int AS employment,
      count(*) FILTER (WHERE has_sponsorship)::int AS sponsorship,
      count(*) FILTER (WHERE has_job_function)::int AS job_function
    FROM base
    GROUP BY GROUPING SETS ((source_vendor), ())
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'source', source,
        'is_total', is_total,
        'total', total,
        'counts', jsonb_build_object(
          'description', description,
          'structured', structured,
          'skills', skills,
          'salary', salary,
          'experience', experience,
          'workplace', workplace,
          'employment', employment,
          'sponsorship', sponsorship,
          'job_function', job_function
        ),
        'rates', jsonb_build_object(
          'description', CASE WHEN total > 0 THEN round(100.0 * description / total, 1) ELSE 0 END,
          'structured', CASE WHEN total > 0 THEN round(100.0 * structured / total, 1) ELSE 0 END,
          'skills', CASE WHEN total > 0 THEN round(100.0 * skills / total, 1) ELSE 0 END,
          'salary', CASE WHEN total > 0 THEN round(100.0 * salary / total, 1) ELSE 0 END,
          'experience', CASE WHEN total > 0 THEN round(100.0 * experience / total, 1) ELSE 0 END,
          'workplace', CASE WHEN total > 0 THEN round(100.0 * workplace / total, 1) ELSE 0 END,
          'employment', CASE WHEN total > 0 THEN round(100.0 * employment / total, 1) ELSE 0 END,
          'sponsorship', CASE WHEN total > 0 THEN round(100.0 * sponsorship / total, 1) ELSE 0 END,
          'job_function', CASE WHEN total > 0 THEN round(100.0 * job_function / total, 1) ELSE 0 END
        )
      )
      ORDER BY is_total DESC, total DESC
    ),
    '[]'::jsonb
  ) INTO v_sources
  FROM agg;

  WITH active_co AS (
    SELECT company_id, count(*)::bigint AS jobs
    FROM public.jobs_v3
    WHERE is_active = true AND is_closed = false AND company_id IS NOT NULL
    GROUP BY 1
  )
  SELECT jsonb_build_object(
    'active_companies', count(*)::int,
    'companies_with_logo', count(*) FILTER (WHERE c.logo_status = 'ok' AND c.logo_url IS NOT NULL)::int,
    'companies_with_description', count(*) FILTER (WHERE c.description IS NOT NULL AND trim(c.description) <> '')::int,
    'job_weighted_logo_pct', COALESCE(round(100.0 * sum(a.jobs) FILTER (WHERE c.logo_status = 'ok' AND c.logo_url IS NOT NULL) / NULLIF(sum(a.jobs), 0), 1), 0),
    'job_weighted_desc_pct', COALESCE(round(100.0 * sum(a.jobs) FILTER (WHERE c.description IS NOT NULL AND trim(c.description) <> '') / NULLIF(sum(a.jobs), 0), 1), 0)
  ) INTO v_company
  FROM active_co a
  JOIN public.companies c ON c.id = a.company_id;

  RETURN jsonb_build_object(
    'generated_at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'sources', v_sources,
    'company_coverage', COALESCE(v_company, '{}'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_job_completeness_matrix() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_job_completeness_matrix() TO service_role;
