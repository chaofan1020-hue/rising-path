-- 0215: Stage U8-6 `job_country_code` Target-Market Semicolon Priority + US City/State Disambiguation
--
-- Fixes three deterministic misclassifications observed in production on 2026-12-29:
--   1. Target-market-aware semicolon lists: when a multi-office role lists a non-target
--      office first and an allowed D11 target market later (e.g.
--      "Beijing; Hong Kong SAR; Taipei", "Malaysia; Singapore",
--      "Abu Dhabi, United Arab Emirates; London, England, United Kingdom",
--      "Bangalore, India; Singapore; Melbourne, Australia"), return the FIRST allowed
--      D11 target market (`HK` / `SG` / `GB`) instead of tagging the role `CN`/`MY`/`AE`/`IN`.
--      When the first segment is ALREADY a target market (e.g. "New York, US; London, UK"),
--      primary-location-first behavior from 0214 is 100% preserved.
--   2. US "New Mexico", "Indiana"/"Indianapolis", and "Alexandria" (VA/MN/NSW/bare):
--      - Strip trailing `- remote` / `- hybrid` / `- onsite` so "Arizona - Remote" resolves `US`.
--      - Guard "new mexico" before 1-word country scan so it never matches `mexico` -> `MX`.
--      - Guard "indiana" / "indianapolis" / explicit US country before `india` / `IN`.
--      - Remove ambiguous bare city `'alexandria' -> 'EG'` from `job_country_taxonomy`
--        (replace with explicit `'alexandria, egypt'` / `'alexandria, eg'`) and add
--        `'alexandria - 56308'` -> `US` so US Virginia/Minnesota Alexandria roles never map to `EG`.
--   3. Pure non-target multi-location strings (e.g. "Bangalore, India; Jakarta, Indonesia")
--      still return their non-target country (`IN`) so ingestion and daily reconciliation drop them.
--
-- Rollback: execute rollback_0215_u8_6_job_country_code_target_multi_and_fixes.sql.

delete from public.job_country_taxonomy
 where token = 'alexandria' and kind = 'city' and country_code = 'EG';

insert into public.job_country_taxonomy (token, kind, country_code, country_name, continent, priority)
values
  ('alexandria, egypt', 'city', 'EG', 'egypt', 'africa', 3),
  ('alexandria, eg', 'city', 'EG', 'egypt', 'africa', 3),
  ('beijing', 'city', 'CN', 'china', 'asia', 3),
  ('suzhou', 'city', 'CN', 'china', 'asia', 3),
  ('bogota', 'city', 'CO', 'colombia', 'south_america', 3),
  ('medan', 'city', 'ID', 'indonesia', 'asia', 3),
  ('south tangerang', 'city', 'ID', 'indonesia', 'asia', 3),
  ('lucknow', 'city', 'IN', 'india', 'asia', 3),
  ('sisli', 'city', 'TR', 'turkey', 'asia', 3),
  ('chon buri', 'city', 'TH', 'thailand', 'asia', 3),
  ('las condes', 'city', 'CL', 'chile', 'south_america', 3),
  ('providencia', 'city', 'CL', 'chile', 'south_america', 3)
on conflict (token, kind) do nothing;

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
  -- Reject bogus Avature/ATS metadata strings such as "Posted: Mar 17, 2026".
  if region ~* '^\s*(posted|date\s*posted|updated|requisition|req(\s*id)?|job\s*id)\s*[:#]' then
    return null;
  end if;

  -- Multi-location semicolon lists:
  -- Prefer the FIRST allowed D11 target-market segment so mixed global postings
  -- (e.g. "Beijing; Hong Kong SAR; Taipei" -> HK, "Malaysia; Singapore" -> SG,
  -- "Abu Dhabi, UAE; London, UK" -> GB) map to the hiring target hub, while
  -- target-first postings ("New York, US; London, UK" -> US) keep primary order.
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

  -- 0a) High-precision disambiguation guards (Stage U4-4 + U8-6):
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
  -- Stage U8-6: US states/cities whose substrings collide with non-target countries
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

  -- 0c) Workday-style location codes: "US-CT-EAST HARTFORD...",
  --     "CA-QC-LONGUEUIL...", "IN-KA-BENGALURU...".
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

  -- Tokenise: split on commas, clean each part, then split on spaced separators.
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

  -- 0) A country marker leading the string: "france > rungis : miami building"
  select t.country_code into leadcc
    from public.job_country_taxonomy t
   where t.kind in ('country', 'alias')
     and t.token = btrim(split_part(segs[1], '>', 1))
   limit 1;

  -- 1) An explicit country in the LAST segment.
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

  -- 1b) Leading marker vs trailing country.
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

  -- 0b) Parenthesised 2-letter group.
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
     where t.kind = 'country_iso' and t.token = isocode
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

  -- 2) City, right to left.
  for i in reverse n .. 1 loop
    select t.country_code into citycc
      from public.job_country_taxonomy t
     where t.kind = 'city' and t.token = segs[i]
     limit 1;
    exit when citycc is not null;
  end loop;

  -- 3) State name / postal code.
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

  -- 4) Word level: check 2-word explicit countries before 1-word countries.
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

  -- 5) Any segment as a country, then the segment before the last.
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

  -- 6) Explicit markers glued into one noisy segment.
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
