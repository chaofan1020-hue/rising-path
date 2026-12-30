-- 0221_s12_4_taxonomy_and_location_fixes.sql
--
-- Stage S12-4: Raw JD Extractor & DB Trigger Hardening
--
-- 1. `job_taxonomy_mapping` & `job_employment_kind(text)`:
--    - Remove false `consultant` / `agency` -> `合同` mappings.
--    - Add `new college grad` / `new college graduate` -> `校招`, `ftc` / `cdd` -> `合同`,
--      `cdi` / `vollzeit` / `unbefristet` -> `社招`.
-- 2. `jobs_v3_sync_employment_kind()` trigger:
--    - Also listen to `employment_type` updates and fall back to `NEW.employment_type`
--      whenever `NEW.job_type` maps to `unknown` or is NULL (fixes 50k `unknown` rows
--      whose `employment_type` already stores `'Full-time'`).
-- 3. `job_country_code(text)`:
--    - Step 0a: Guard `Tel Aviv, 05, IL, United States` -> `'IL'` (not US Illinois)
--      and `Chennai, DLF IT Park, Italy` -> `'IN'` (not Italy).
--    - Step 0b: Check `t.kind IN ('country_iso', 'alias')` for parenthesised 2-letter
--      codes so `One Canada Square (UK)` resolves `(uk)` -> `'GB'` instead of scanning
--      building name `Canada` -> `'CA'`!
-- 4. `jobs_v3_sync_s12_filter_fields()`:
--    - Handle placeholder zero-floor rows (`salary_annual_min IS NULL AND salary_annual_max IS NOT NULL`)
--      so `salary_usd_min` stays NULL while `salary_usd_max` stores the USD ceiling cleanly.
--
-- Rollback: execute `supabase/migrations/rollback_0221_s12_4_taxonomy_and_location_fixes.sql`.

begin;

-- ---------------------------------------------------------------- 1. taxonomy mapping fixes

delete from public.job_taxonomy_mapping
where dimension = 'employment_kind'
  and raw_key in ('consultant', 'agency');

insert into public.job_taxonomy_mapping (dimension, raw_value, canonical_code, confidence, match_method)
values
  ('employment_kind', 'new college grad', '校招', 1.00, 'exact'),
  ('employment_kind', 'new college graduate', '校招', 1.00, 'exact'),
  ('employment_kind', 'ftc', '合同', 1.00, 'exact'),
  ('employment_kind', 'cdd', '合同', 1.00, 'exact'),
  ('employment_kind', 'cdi', '社招', 1.00, 'exact'),
  ('employment_kind', 'vollzeit', '社招', 1.00, 'exact'),
  ('employment_kind', 'unbefristet', '社招', 1.00, 'exact'),
  ('employment_kind', 'temps plein', '社招', 1.00, 'exact'),
  ('employment_kind', 'temps partiel', '兼职', 1.00, 'exact'),
  ('employment_kind', 'stage', '实习', 1.00, 'exact'),
  ('employment_kind', 'stagiaire', '实习', 1.00, 'exact'),
  ('employment_kind', 'alternance', '实习', 1.00, 'exact'),
  ('employment_kind', 'werkstudent', '实习', 1.00, 'exact'),
  ('employment_kind', 'praktikum', '实习', 1.00, 'exact')
on conflict (dimension, raw_key) do update set
  canonical_code = excluded.canonical_code,
  confidence = excluded.confidence,
  match_method = 'exact',
  updated_at = now();

create or replace function public.job_employment_kind(raw text)
returns text
language sql
immutable
parallel safe
as $fn$
  select case
    when raw is null or btrim(raw) = '' then 'unknown'
    when btrim(raw) in ('实习', '校招', '社招', '兼职', '合同') then btrim(raw)
    when lower(btrim(raw)) in ('未知', '未注明', 'unknown', 'not specified', 'n/a', 'na', 'other') then 'unknown'
    when lower(btrim(raw)) ~ '\m(intern(ship)?|trainee|apprentice|working student|co[ _-]?op|placement|summer analyst|summer associate|werkstudent|praktikum|stage|stagiaire|alternance)\M' then '实习'
    when lower(btrim(raw)) ~ '\m(part[ _-]?time|teilzeit|temps partiel|casual)\M' then '兼职'
    when lower(btrim(raw)) ~ '\m(contractor|contracting|temporar\w*|temp|locum|freelance|1099|prn|seasonal|fixed[ _-]?term|ftc|cdd)\M'
      or (lower(btrim(raw)) ~ '\mcontract\M' and lower(btrim(raw)) !~ '\mcontract\s+(manager|specialist|administrator|negotiator|analyst|counsel|attorney|director|lead|coordinator|officer)\M') then '合同'
    when lower(btrim(raw)) ~ '\m(new[ _-]?(college[ _-]?)?grad(uate)?|graduate|campus|entry[ _-]?level|early career)\M' then '校招'
    when btrim(raw) = '校园招聘' then '校招'
    when lower(btrim(raw)) in (
      'ft', 'fte', 'regular', 'permanent', 'indefinite', 'employee',
      'experienced', 'professional', 'regular employee', 'full time employee',
      'cdi', 'vollzeit', 'unbefristet', 'temps plein'
    ) then '社招'
    when lower(btrim(raw)) ~ '\m(full[ _-]?time|experienced|professional|cdi|vollzeit|unbefristet)\M' then '社招'
    else 'unknown'
  end;
$fn$;

-- ---------------------------------------------------------------- 2. dual-column employment_kind trigger

create or replace function public.jobs_v3_sync_employment_kind()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  mapped_code text;
  fallback_code text;
begin
  if new.job_type is not null and btrim(new.job_type::text) <> '' then
    select m.canonical_code into mapped_code
    from public.job_taxonomy_mapping m
    where m.dimension = 'employment_kind'
      and m.raw_key = public.job_taxonomy_key(new.job_type::text);

    if mapped_code is null then
      insert into public.job_taxonomy_miss (dimension, raw_value, hits, first_seen_at, last_seen_at)
      values ('employment_kind', btrim(new.job_type::text), 1, now(), now())
      on conflict (dimension, raw_value) do update set
        hits = public.job_taxonomy_miss.hits + 1,
        last_seen_at = now();
    end if;
  end if;

  -- Fallback to structured `employment_type` when `job_type` is missing or unknown (Stage S12-4).
  if (mapped_code is null or mapped_code = 'unknown')
     and new.employment_type is not null
     and btrim(new.employment_type::text) <> '' then
    select m.canonical_code into fallback_code
    from public.job_taxonomy_mapping m
    where m.dimension = 'employment_kind'
      and m.raw_key = public.job_taxonomy_key(new.employment_type::text);

    if fallback_code is null then
      fallback_code := public.job_employment_kind(new.employment_type::text);
    end if;
    if fallback_code is not null and fallback_code <> 'unknown' then
      mapped_code := fallback_code;
    end if;
  end if;

  new.employment_kind := coalesce(mapped_code, 'unknown');
  return new;
end;
$fn$;

drop trigger if exists jobs_v3_employment_kind_sync on public.jobs_v3;
create trigger jobs_v3_employment_kind_sync
before insert or update of job_type, employment_type on public.jobs_v3
for each row execute function public.jobs_v3_sync_employment_kind();

-- ---------------------------------------------------------------- 3. job_country_code Canary Wharf & Tel Aviv/Chennai fixes

create or replace function public.job_country_code(region text)
 returns character
 language plpgsql
 stable parallel safe
 set search_path to 'public'
as $function$
declare
  v text;
  raw text[];
  segs text[] := '{}';
  s text;
  piece text;
  w text;
  words text[];
  i int;
  n int;
  lasttok text;
  g1 text;
  g2 text;
  found text;
  first_non_target char(2);
  lastcc char(2);
  citycc char(2);
  statecc char(2);
  isocc char(2);
  isocode text;
  pre text;
  nearby char(2);
  leadcc char(2);
  tailcc char(2);
  target_codes constant text[] := array[
    'US','CA',
    'GB','DE','FR','NL','ES','SE','PL','IE','IT','CH','PT','BE','NO',
    'RO','FI','DK','AT','CZ','HU','UA','BG','LT','GR','LU','RS','SK',
    'CY','HR','EE','LV','MT','SI','MK','AL','MD','IS','BA','XK','ME',
    'MC','AD','SM',
    'AU','NZ',
    'JP','KR','SG','HK','TW'
  ];
begin
  if region is null or btrim(region) = '' then
    return null;
  end if;
  if region ~* '^\s*(posted|date\s*posted|updated|requisition|req(\s*id)?|job\s*id)\s*[:#]' then
    return null;
  end if;

  if position(';' in region) > 0 then
    first_non_target := null;
    foreach piece in array regexp_split_to_array(region, '\s*;\s*') loop
      piece := btrim(piece);
      if piece <> '' then
        found := public.job_country_code(piece);
        if found is not null then
          if btrim(found) = any (target_codes) then
            return found;
          elsif first_non_target is null then
            first_non_target := found;
          end if;
        end if;
      end if;
    end loop;
    if first_non_target is not null then
      return first_non_target;
    end if;
  end if;

  if region ~ '^[a-zA-Z]{2,3}\.[a-zA-Z]{2}\.' then
    v := public.job_location_normalize(replace(region, '.', ','));
  else
    v := public.job_location_normalize(region);
  end if;
  if v is null or v = '' then
    return null;
  end if;
  if v = any (array['worldwide', 'remote', 'world wide', 'anywhere', 'global', 'nationwide', 'all cities', 'various locations', 'multiple locations', 'flexible', 'not specified', 'unknown', '未注明', '不限', '远程']) then
    return null;
  end if;

  -- 0a) High-precision disambiguation guards (Stage U4-4 + U8-6 + S12-4):
  if v ~ '(^|[^a-z])tel\s+aviv([^a-z]|$)'
     and v !~ '(^|[^a-z])(new\s+york|san\s+francisco|austin|boston|seattle|chicago|london)([^a-z]|$)' then
    return 'IL';
  end if;
  if v ~ '(^|[^a-z])chennai([^a-z]|$)'
     and v ~ '(^|[^a-z])(dlf\s+it\s+park|it\s+park)([^a-z]|$)'
     and v !~ '(^|[^a-z])(milan|milano|rome|roma|turin|torino|bologna|florence)([^a-z]|$)' then
    return 'IN';
  end if;
  if v ~ '(^|[^a-z])(canary\s+wharf|one\s+canada\s+square)([^a-z]|$)' then
    return 'GB';
  end if;
  if v ~ '(^|[^a-z])(hong\s+kong|kowloon)([^a-z]|$)'
     and v !~ '(^|[^a-z])(united\s+states|united\s+kingdom|singapore|germany|france|japan|australia|canada)([^a-z]|$)' then
    return 'HK';
  end if;
  if v ~ '(^|[^a-z])(taiwan|taipei|hsinchu|taichung|kaohsiung|taoyuan)([^a-z]|$)'
     and v !~ '(^|[^a-z])(united\s+states|united\s+kingdom|singapore|germany|france|japan|australia|canada)([^a-z]|$)' then
    return 'TW';
  end if;
  if v ~ '(^|[^a-z])(gyeonggi-do|seoul)([^a-z]|$)'
     and v !~ '(^|[^a-z])(united\s+states|united\s+kingdom|singapore|germany|france|japan|australia|canada)([^a-z]|$)' then
    return 'KR';
  end if;
  if v ~ '(^|[^a-z])georgia([^a-z]|$)'
     and v ~ '(^|[^a-z])(united\s+states|usa|u\.s\.|atlanta|alpharetta|savannah|marietta|augusta|warner\s+robins|roswell|macon|decatur|kennesaw|norcross|duluth)([^a-z]|$)' then
    return 'US';
  end if;
  if v ~ '(^|[^a-z])new\s+mexico([^a-z]|$)' then
    return 'US';
  end if;
  if v ~ '(^|[^a-z])(indiana|indianapolis)([^a-z]|$)'
     and v !~ '(^|[^a-z])(bengaluru|bangalore|hyderabad|mumbai|chennai|pune|delhi|noida|gurgaon|gurugram|kolkata)([^a-z]|$)' then
    return 'US';
  end if;
  if v ~ '(^|[^a-z])alexandria\s*[-,]\s*(56308|va|virginia|mn|minnesota|la|louisiana)([^a-z]|$)' then
    return 'US';
  end if;
  if v ~ '(^|[^a-z])alexandria([^a-z]|$)'
     and v ~ '(^|[^a-z])(united\s+states|usa|virginia|minnesota|texas|austin|hampton|norfolk)([^a-z]|$)' then
    return 'US';
  end if;

  -- 0c) Workday-style location codes
  if v ~ '^[a-z]{2}-[a-z]{2}-' then
    g1 := split_part(v, '-', 1);
    g2 := split_part(v, '-', 2);
    if g1 = 'us' then
      return 'US';
    end if;
    if g1 = 'ca' and exists (
      select 1 from public.job_country_taxonomy t
       where t.kind = 'state' and t.token = g2 || ',ca'
    ) then
      return 'CA';
    end if;
    select t.country_code into found
      from public.job_country_taxonomy t
     where t.kind = 'country_iso' and t.token = g1;
    if found is not null and not exists (
      select 1 from public.job_country_taxonomy t
       where t.kind = 'state' and t.token = g1 || ',us'
    ) then
      return found;
    end if;
  end if;

  raw := string_to_array(v, ',');
  for i in 1 .. coalesce(array_length(raw, 1), 0) loop
    s := btrim(raw[i]);
    if s ~ '^[a-z]{2}:\s' then
      s := substring(s from '^[a-z]{2}');
    end if;
    s := regexp_replace(s, '^\d{4,7}(-\d{4,7})?\s+', '');
    s := regexp_replace(s, '\s+\d{4,7}(-\d{4,7})?$', '');
    s := regexp_replace(s, '\s*\([^)]*\)\s*$', '');
    s := regexp_replace(
      s,
      '\s*[\s-]+(office|hq|headquarters|corporate|campus|building|bldg|site|facility|fab\s*\d+|area|(metropolitan|metropolitain|metro)\s*area|metro|state|remote|hybrid|on-?site)$',
      '');
    s := regexp_replace(s, '\s+(bay)$', '');
    s := regexp_replace(
      s,
      '^(greater|all of|the|hybrid|remote-friendly|remote|home\s*-?\s*based|anywhere|any city|location|multiple|various)\s+',
      '');
    s := btrim(btrim(s), ' -/|~');
    if s = '' then
      continue;
    end if;
    foreach piece in array regexp_split_to_array(s, '\s+[-/|~]\s+') loop
      piece := btrim(btrim(piece), ' -/|~');
      if piece <> '' then
        segs := segs || piece;
      end if;
    end loop;
  end loop;

  n := coalesce(array_length(segs, 1), 0);
  if n = 0 then
    return null;
  end if;
  lasttok := segs[n];

  select t.country_code into leadcc
    from public.job_country_taxonomy t
   where t.kind in ('country', 'alias')
     and t.token = btrim(split_part(segs[1], '>', 1))
   limit 1;

  if not exists (
    select 1 from public.job_country_taxonomy s2
     where s2.kind = 'state'
       and s2.token = lasttok || ',' || lower(s2.country_code::text)
  ) then
    select t.country_code into tailcc
      from public.job_country_taxonomy t
     where t.kind in ('country', 'alias')
       and t.token = lasttok
     limit 1;
    if tailcc is null and (n >= 3 or v ~ '\([a-z]{2}\)') then
      select t.country_code into tailcc
        from public.job_country_taxonomy t
       where t.kind = 'country_iso' and t.token = lasttok
       limit 1;
    end if;
  end if;

  if tailcc is not null then
    if leadcc is null or leadcc = tailcc then
      return tailcc;
    end if;
    if leadcc in ('AL', 'ME', 'GE', 'JM') and tailcc in ('CO', 'BR', 'US', 'MX', 'AR', 'PE', 'CL') then
      return tailcc;
    end if;
    if exists (
      select 1 from public.job_country_taxonomy s2
       where s2.kind = 'state'
         and s2.token = segs[1] || ',' || lower(tailcc::text)
    ) then
      return tailcc;
    end if;
    if n > 2 then
      for i in 2 .. n - 1 loop
        if exists (
          select 1 from public.job_country_taxonomy s2
           where s2.kind = 'state'
             and s2.token = segs[i] || ',' || lower(tailcc::text)
        ) then
          return tailcc;
        end if;
      end loop;
    end if;
    return leadcc;
  end if;
  if leadcc is not null then
    return leadcc;
  end if;

  -- 0b) Parenthesised 2-letter group: check BOTH country_iso AND alias (fixes "(UK)" -> GB!)
  isocode := (regexp_match(v, '\(([a-z]{2})\)'))[1];
  if isocode is not null then
    pre := btrim(regexp_replace(v, '\s*\([a-z]{2}\).*$', ''));
    pre := btrim(split_part(pre, ',', coalesce(array_length(string_to_array(pre, ','), 1), 1)));
    if pre <> '' then
      select t.country_code into nearby
        from public.job_country_taxonomy t
       where (t.kind = 'city' and t.token = pre)
          or (t.kind = 'state' and t.token = pre || ',' || lower(t.country_code::text))
       limit 1;
      if nearby is not null then
        return nearby;
      end if;
    end if;
    select t.country_code into found
      from public.job_country_taxonomy t
     where t.kind in ('country_iso', 'alias') and t.token = isocode
     limit 1;
    if found is not null then
      return found;
    end if;
    select s2.country_code into found
      from public.job_country_taxonomy s2
     where s2.kind = 'state'
       and s2.token = isocode || ',' || lower(s2.country_code::text)
     order by s2.priority
     limit 1;
    if found is not null then
      return found;
    end if;
  end if;

  for i in reverse n .. 1 loop
    select t.country_code into citycc
      from public.job_country_taxonomy t
     where t.kind = 'city' and t.token = segs[i]
     limit 1;
    exit when citycc is not null;
  end loop;

  select s2.country_code into statecc
    from public.job_country_taxonomy s2
   where s2.kind = 'state'
     and s2.token = lasttok || ',' || lower(s2.country_code::text)
   order by s2.priority
   limit 1;
  if statecc is null and lasttok ~ '\s[a-z]{2}$' then
    select s2.country_code into statecc
      from public.job_country_taxonomy s2
     where s2.kind = 'state'
       and s2.token = (regexp_match(lasttok, '([a-z]{2})$'))[1] || ',' || lower(s2.country_code::text)
     order by s2.priority
     limit 1;
  end if;
  if statecc is not null then
    if citycc is not null and citycc <> statecc and exists (
      select 1 from public.job_country_taxonomy s3
       where s3.kind = 'state'
         and s3.token = lasttok || ',' || lower(citycc::text)
    ) then
      return citycc;
    end if;
    if citycc is not null and exists (
      select 1 from public.job_country_taxonomy c
       where c.kind in ('country', 'alias') and c.token = lasttok
    ) then
      return citycc;
    end if;
    if char_length(lasttok) = 2 then
      select t.country_code into isocc
        from public.job_country_taxonomy t
       where t.kind = 'country_iso' and t.token = lasttok
       limit 1;
      if isocc is not null then
        if n >= 2 then
          for i in 1 .. n - 1 loop
            if exists (
              select 1 from public.job_country_taxonomy c2
               where c2.country_code = isocc
                 and (
                   (c2.kind in ('country', 'alias') and c2.token = segs[i])
                   or (c2.kind = 'state' and c2.token = segs[i] || ',' || lower(isocc::text))
                 )
            ) then
              return isocc;
            end if;
          end loop;
        end if;
        if citycc is not null then
          if citycc = isocc then
            return isocc;
          else
            return statecc;
          end if;
        end if;
      end if;
    end if;
    return statecc;
  end if;
  if citycc is not null then
    return citycc;
  end if;

  words := regexp_split_to_array(v, '[^a-z0-9]+');
  if coalesce(array_length(words, 1), 0) >= 2 then
    for i in 1 .. array_length(words, 1) - 1 loop
      select t.country_code into found
        from public.job_country_taxonomy t
       where t.kind in ('country', 'alias')
         and t.token = btrim(words[i]) || ' ' || btrim(words[i + 1])
       limit 1;
      if found is not null then
        return found;
      end if;
    end loop;
  end if;
  for i in 1 .. coalesce(array_length(words, 1), 0) loop
    w := btrim(words[i]);
    if w = '' then
      continue;
    end if;
    select t.country_code into found
      from public.job_country_taxonomy t
     where t.kind = 'country' and t.token = w
     limit 1;
    if found is not null then
      return found;
    end if;
  end loop;
  if coalesce(array_length(words, 1), 0) >= 2 then
    select s2.country_code into found
      from public.job_country_taxonomy s2
     where s2.kind = 'state'
       and s2.token = btrim(words[array_length(words, 1)]) || ',' || lower(s2.country_code::text)
     order by s2.priority
     limit 1;
    if found is not null then
      return found;
    end if;
    for i in 1 .. array_length(words, 1) - 1 loop
      select t.country_code into found
        from public.job_country_taxonomy t
       where t.kind = 'city'
         and t.token = btrim(words[i]) || ' ' || btrim(words[i + 1])
       limit 1;
      if found is not null then
        return found;
      end if;
    end loop;
  end if;
  for i in reverse coalesce(array_length(words, 1), 0) .. 1 loop
    w := btrim(words[i]);
    if w = '' then
      continue;
    end if;
    select t.country_code into found
      from public.job_country_taxonomy t
     where t.kind = 'city' and t.token = w
     limit 1;
    if found is not null then
      return found;
    end if;
  end loop;

  for i in 1 .. n loop
    select t.country_code into found
      from public.job_country_taxonomy t
     where t.kind in ('country', 'alias') and t.token = segs[i]
     limit 1;
    if found is not null then
      return found;
    end if;
  end loop;
  if n > 2 then
    select t.country_code into found
      from public.job_country_taxonomy t
     where t.kind in ('country', 'alias') and t.token = segs[n - 1]
     limit 1;
    if found is not null then
      return found;
    end if;
  end if;

  if v ~ '(^|[^a-z])(usa|u\.s\.a\.?|us|united states|u\.s\.)([^a-z]|$)' then
    return 'US';
  end if;
  if v ~ '(^|[^a-z])(uk|u\.k\.|united kingdom|great britain)([^a-z]|$)' then
    return 'GB';
  end if;
  if v ~ '(^|[^a-z])(uae|u\.a\.e\.)([^a-z]|$)' then
    return 'AE';
  end if;

  return null;
end;
$function$;

-- ---------------------------------------------------------------- 4. USD trigger ceiling-only support

create or replace function public.jobs_v3_sync_s12_filter_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_co_countries text[];
  v_co_programs text[];
  v_sp text := lower(btrim(coalesce(new.sponsorship, 'unknown')));
  v_cc text := upper(btrim(coalesce(new.country_code, '')));
  v_usd_lo integer;
  v_usd_hi integer;
begin
  -- 1. Official USD salary (supports both [min, max] and max-only placeholder-zero rows)
  if (new.salary_annual_min is not null or new.salary_annual_max is not null)
     and new.salary_currency is not null
     and public.job_currency_is_local(new.salary_currency::text, v_cc) then
    v_usd_lo := case when new.salary_annual_min is not null
      then public.job_salary_to_usd(new.salary_annual_min, new.salary_currency::text)
      else null end;
    v_usd_hi := case when new.salary_annual_max is not null
      then public.job_salary_to_usd(new.salary_annual_max, new.salary_currency::text)
      else v_usd_lo end;
    if v_usd_lo is not null and v_usd_hi is not null and v_usd_hi < v_usd_lo then
      v_usd_hi := v_usd_lo;
    end if;
    new.salary_usd_min := v_usd_lo;
    new.salary_usd_max := v_usd_hi;
  else
    new.salary_usd_min := null;
    new.salary_usd_max := null;
  end if;

  if new.salary_usd_min is not null or new.salary_usd_max is not null then
    new.est_salary_usd_min := null;
    new.est_salary_usd_max := null;
  end if;

  new.eff_salary_usd_min := coalesce(new.salary_usd_min, new.est_salary_usd_min);
  new.eff_salary_usd_max := coalesce(new.salary_usd_max, new.est_salary_usd_max);

  if new.company_id is not null and v_sp <> 'no' then
    select c.sponsor_countries, c.sponsor_programs
      into v_co_countries, v_co_programs
    from public.companies c
    where c.id = new.company_id;
  end if;

  new.sponsor_supported := (v_sp = 'yes')
    or (v_sp <> 'no' and v_cc <> '' and v_co_countries is not null and v_cc = any(v_co_countries));

  if v_sp <> 'no' and v_cc = 'US' and v_co_programs is not null then
    new.sponsor_programs := v_co_programs;
  else
    new.sponsor_programs := '{}'::text[];
  end if;

  if new.country_codes is null and v_cc <> '' then
    new.country_codes := array[v_cc];
  end if;

  return new;
end;
$fn$;

commit;
