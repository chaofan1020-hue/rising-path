-- 0214: Stage U8-5 `job_country_code` ISO-suffix disambiguation + `wa,us` tie-break
-- + unambiguous DE/NL/CA city entries discovered during the Bucket 4 salary-currency audit.
--
-- Fixes three deterministic misclassifications in `public.job_country_code(region text)`:
--  1. Trailing colliding 2-letter ISO country codes (`CA`, `DE`, `NL`, `ME`):
--     When an earlier segment explicitly names the ISO country or one of its
--     provinces/states (e.g. "Moberly Lake, British Columbia, Canada, CA",
--     "Hagersville, Canada, CA", "Goodwood, ON,CA", "Kirkland, QC, ca"),
--     return `isocc` (`CA`/`DE`/`NL`) instead of US state `CA`/`DE` or CA province `NL`.
--  2. `wa,us` vs `wa,au`: both shared priority=5 so alphabetical sort returned AU
--     for bare US Washington towns like "Bingen, WA". Set `wa,us` priority=4 while
--     Western Australian cities (Perth/Fremantle/Henderson/Bunbury) continue matching
--     Step 2 (`city='AU'`) first.
--  3. Add unambiguous DE/NL/CA cities (Oberhausen, Heppenheim, Paderborn, Vianen,
--     Rijswijk, Amstelveen, Ste-Julie, Boucherville, Red Deer, etc.) so
--     Teamtailor/Workday postings resolve to their true country without guessing.
--
-- Rollback: execute rollback_0214_u8_5_job_country_code_iso_suffix_fix.sql.

update public.job_country_taxonomy
   set priority = 4
 where token = 'wa,us' and kind = 'state' and country_code = 'US';

insert into public.job_country_taxonomy (token, kind, country_code, country_name, continent, priority)
values
  -- Germany (unambiguous cities from Teamtailor/Workday Bucket 4 audit)
  ('oberhausen', 'city', 'DE', 'germany', 'europe', 3),
  ('heppenheim', 'city', 'DE', 'germany', 'europe', 3),
  ('heppenheim (bergstraße)', 'city', 'DE', 'germany', 'europe', 3),
  ('paderborn', 'city', 'DE', 'germany', 'europe', 3),
  ('grafenau', 'city', 'DE', 'germany', 'europe', 3),
  ('wolkenstein', 'city', 'DE', 'germany', 'europe', 3),
  ('erzgebirge', 'city', 'DE', 'germany', 'europe', 3),
  ('heilbronn', 'city', 'DE', 'germany', 'europe', 3),
  ('burscheid', 'city', 'DE', 'germany', 'europe', 3),
  ('schwabach', 'city', 'DE', 'germany', 'europe', 3),
  ('andernach', 'city', 'DE', 'germany', 'europe', 3),
  ('schwerin', 'city', 'DE', 'germany', 'europe', 3),
  ('hanau', 'city', 'DE', 'germany', 'europe', 3),
  ('ehningen', 'city', 'DE', 'germany', 'europe', 3),
  ('heidenheim an der brenz', 'city', 'DE', 'germany', 'europe', 3),
  ('luedinghausen', 'city', 'DE', 'germany', 'europe', 3),
  ('lüdinghausen', 'city', 'DE', 'germany', 'europe', 3),
  ('poppendorf', 'city', 'DE', 'germany', 'europe', 3),
  ('freiburg im breisgau', 'city', 'DE', 'germany', 'europe', 3),
  ('altenkirchen', 'city', 'DE', 'germany', 'europe', 3),
  ('lübeck', 'city', 'DE', 'germany', 'europe', 3),
  ('lubeck', 'city', 'DE', 'germany', 'europe', 3),
  ('erding', 'city', 'DE', 'germany', 'europe', 3),
  -- Netherlands (unambiguous cities mis-tagged via NL -> Newfoundland Canada)
  ('vianen', 'city', 'NL', 'netherlands', 'europe', 3),
  ('rijswijk', 'city', 'NL', 'netherlands', 'europe', 3),
  ('amstelveen', 'city', 'NL', 'netherlands', 'europe', 3),
  ('nunspeet', 'city', 'NL', 'netherlands', 'europe', 3),
  ('geleen', 'city', 'NL', 'netherlands', 'europe', 3),
  ('apeldoorn', 'city', 'NL', 'netherlands', 'europe', 3),
  ('rosmalen', 'city', 'NL', 'netherlands', 'europe', 3),
  ('terneuzen', 'city', 'NL', 'netherlands', 'europe', 3),
  ('capelle aan den ijssel', 'city', 'NL', 'netherlands', 'europe', 3),
  -- Canada (unambiguous cities/regions mis-tagged via CA -> California US)
  ('ste-julie', 'city', 'CA', 'canada', 'north_america', 3),
  ('sainte-julie', 'city', 'CA', 'canada', 'north_america', 3),
  ('boucherville', 'city', 'CA', 'canada', 'north_america', 3),
  ('chateauguay', 'city', 'CA', 'canada', 'north_america', 3),
  ('châteauguay', 'city', 'CA', 'canada', 'north_america', 3),
  ('cowansville', 'city', 'CA', 'canada', 'north_america', 3),
  ('brockville', 'city', 'CA', 'canada', 'north_america', 3),
  ('red deer', 'city', 'CA', 'canada', 'north_america', 3),
  ('hagersville', 'city', 'CA', 'canada', 'north_america', 3),
  ('carseland', 'city', 'CA', 'canada', 'north_america', 3),
  ('moberly lake', 'city', 'CA', 'canada', 'north_america', 3),
  ('capitale nationale', 'city', 'CA', 'canada', 'north_america', 3),
  ('capitale-nationale', 'city', 'CA', 'canada', 'north_america', 3),
  ('monteregie', 'city', 'CA', 'canada', 'north_america', 3),
  ('montérégie', 'city', 'CA', 'canada', 'north_america', 3),
  ('estrie', 'city', 'CA', 'canada', 'north_america', 3),
  -- UK (unambiguous towns & ISO-3 prefix from Bucket 4 audit)
  ('gbr', 'alias', 'GB', 'united kingdom', 'europe', 2),
  ('thetford', 'city', 'GB', 'united kingdom', 'europe', 3),
  ('fawley', 'city', 'GB', 'united kingdom', 'europe', 3),
  ('tutbury', 'city', 'GB', 'united kingdom', 'europe', 3),
  ('dalston', 'city', 'GB', 'united kingdom', 'europe', 3),
  -- France (Bucket 4)
  ('la seyne sur mer', 'city', 'FR', 'france', 'europe', 3),
  ('la seyne-sur-mer', 'city', 'FR', 'france', 'europe', 3),
  -- Australia WA cities (ensure Perth/Henderson stay AU after wa,us priority=4)
  ('fremantle', 'city', 'AU', 'australia', 'oceania', 3),
  ('bunbury', 'city', 'AU', 'australia', 'oceania', 3),
  ('kalgoorlie', 'city', 'AU', 'australia', 'oceania', 3),
  ('west perth', 'city', 'AU', 'australia', 'oceania', 3)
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
  lastcc char(2);
  citycc char(2);
  statecc char(2);
  isocc char(2);
  isocode text;
  pre text;
  nearby char(2);
  leadcc char(2);
  tailcc char(2);
begin
  if region is null or btrim(region) = '' then
    return null;
  end if;
  -- Reject bogus Avature/ATS metadata strings such as "Posted: Mar 17, 2026".
  if region ~* '^\s*(posted|date\s*posted|updated|requisition|req(\s*id)?|job\s*id)\s*[:#]' then
    return null;
  end if;

  -- Multi-location semicolon lists (e.g. "New York, NY, USA; Dublin, Ireland; ... India; London, U"):
  -- resolve the primary (first) location before falling back to later locations so trailing
  -- secondary offices never override the primary posting country.
  if position(';' in region) > 0 then
    foreach piece in array regexp_split_to_array(region, '\s*;\s*') loop
      piece := btrim(piece);
      if piece <> '' then
        found := public.job_country_code(piece);
        if found is not null then
          return found;
        end if;
      end if;
    end loop;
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

  -- 0a) High-precision disambiguation guards (Stage U4-4):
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
      '\s*[\s-]+(office|hq|headquarters|corporate|campus|building|bldg|site|facility|fab\s*\d+|area|(metropolitan|metropolitain|metro)\s*area|metro|state)$',
      '');
    s := regexp_replace(
      s,
      '\s*[\s-]+(office|hq|headquarters|corporate|campus|building|bldg|site|facility|fab\s*\d+|area|(metropolitan|metropolitain|metro)\s*area|metro|state)$',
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
    -- U8-5: When Step 2 resolved an unambiguous city (`Perth` -> AU, `Seattle` -> US)
    -- and `lasttok` is a valid state/province of that same country (`wa,au` / `wa,us`),
    -- honor `citycc` instead of letting state-priority tie-break pick the wrong country.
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
        -- U8-5: When an earlier segment explicitly names the ISO country or one of its
        -- states/provinces (e.g. "Moberly Lake, British Columbia, Canada, CA",
        -- "Goodwood, ON, CA", "Kirkland, QC, ca"), the trailing 2-letter token is the
        -- ISO country code, not US state CA/DE or CA province NL.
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
